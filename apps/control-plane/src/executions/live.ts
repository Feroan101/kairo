import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { Database } from "../db/client.ts";
import { notFound, unauthorized } from "../errors.ts";
import { getAuthenticationContext } from "../identity/authorization.ts";
import {
  assertOrganizationRole,
  authenticateSession,
  recordAuditEvent,
} from "../identity/service.ts";
import { isValidSessionToken } from "../identity/session-token.ts";
import { type ExecutionEventSummary, listExecutionEvents } from "./events.ts";
import { onLiveExecutionChanged, onLiveExecutionEvent } from "./live-bus.ts";
import { ExecutionParamsSchema } from "./schemas.ts";
import { type ExecutionSummary, getExecution } from "./service.ts";

export const EXECUTION_LIVE_SUBPROTOCOL = "bearer";

const WS_OPEN = 1;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

export interface LiveHubLogger {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
  error(payload: Record<string, unknown>, message: string): void;
}

export function executionSummaryResponse(execution: ExecutionSummary) {
  return {
    ...execution,
    startedAt: execution.startedAt?.toISOString() ?? null,
    finishedAt: execution.finishedAt?.toISOString() ?? null,
    cancellationRequestedAt: execution.cancellationRequestedAt?.toISOString() ?? null,
    createdAt: execution.createdAt.toISOString(),
    updatedAt: execution.updatedAt.toISOString(),
  };
}

export type SerializedExecution = ReturnType<typeof executionSummaryResponse>;

export function serializeEventSummary(event: ExecutionEventSummary) {
  return {
    ...event,
    occurredAt: event.occurredAt.toISOString(),
    receivedAt: event.receivedAt.toISOString(),
  };
}

export type SerializedExecutionEvent = ReturnType<typeof serializeEventSummary>;

export type ExecutionLiveServerMessage =
  | { type: "snapshot"; execution: SerializedExecution; events: SerializedExecutionEvent[] }
  | { type: "event"; event: SerializedExecutionEvent }
  | { type: "execution"; execution: SerializedExecution }
  | { type: "pong"; at: string };

interface ClientSubscription {
  isAlive: boolean;
}

interface ExecutionBucket {
  organizationId: string;
  executionId: string;
  clients: Map<WebSocket, ClientSubscription>;
  versionKey: string | null;
  syncing: boolean;
  dirty: boolean;
}

export interface ExecutionLiveHubOptions {
  database: Database;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  logger?: LiveHubLogger;
}

function bucketKey(organizationId: string, executionId: string): string {
  return `${organizationId}:${executionId}`;
}

function executionVersionKey(execution: ExecutionSummary): string {
  return [
    execution.status,
    execution.updatedAt.toISOString(),
    execution.cancellationRequestedAt?.toISOString() ?? "",
    execution.failureCode ?? "",
  ].join("|");
}

export class ExecutionLiveHub {
  private readonly database: Database;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly logger?: LiveHubLogger;
  private readonly buckets = new Map<string, ExecutionBucket>();
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private readonly heartbeatTimer: ReturnType<typeof setInterval>;
  private readonly unsubscribers: Array<() => void>;
  private closed = false;

  constructor(options: ExecutionLiveHubOptions) {
    this.database = options.database;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.logger = options.logger;

    this.unsubscribers = [
      onLiveExecutionEvent((notification) => {
        if (this.closed) return;
        const bucket = this.buckets.get(
          bucketKey(notification.organizationId, notification.executionId),
        );
        if (!bucket || bucket.organizationId !== notification.organizationId) return;
        this.broadcast(bucket, { type: "event", event: serializeEventSummary(notification.event) });
        this.scheduleSync(bucket);
      }),
      onLiveExecutionChanged((notification) => {
        if (this.closed) return;
        const bucket = this.buckets.get(
          bucketKey(notification.organizationId, notification.executionId),
        );
        if (!bucket || bucket.organizationId !== notification.organizationId) return;
        this.scheduleSync(bucket);
      }),
    ];

    this.pollTimer = setInterval(() => {
      for (const bucket of this.buckets.values()) {
        this.scheduleSync(bucket);
      }
    }, this.pollIntervalMs);
    this.pollTimer.unref();

    this.heartbeatTimer = setInterval(() => {
      this.heartbeat();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();
  }

  async handleConnection(
    socket: WebSocket,
    organizationId: string,
    executionId: string,
  ): Promise<void> {
    if (this.closed) {
      socket.close(1001, "Server shutting down");
      return;
    }

    const key = bucketKey(organizationId, executionId);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        organizationId,
        executionId,
        clients: new Map(),
        versionKey: null,
        syncing: false,
        dirty: false,
      };
      this.buckets.set(key, bucket);
    }
    const activeBucket = bucket;
    activeBucket.clients.set(socket, { isAlive: true });

    socket.on("pong", () => {
      const client = activeBucket.clients.get(socket);
      if (client) client.isAlive = true;
    });
    socket.on("message", (data) => {
      this.handleClientMessage(socket, data.toString());
    });
    socket.on("close", () => {
      this.removeClient(activeBucket, socket);
    });
    socket.on("error", () => {
      this.removeClient(activeBucket, socket);
    });

    try {
      const execution = await getExecution(this.database, organizationId, executionId);
      if (this.closed || !activeBucket.clients.has(socket)) return;
      if (!execution) {
        socket.close(4404, "Execution not found");
        return;
      }
      const events = await listExecutionEvents(this.database, organizationId, executionId);
      if (this.closed || !activeBucket.clients.has(socket)) return;
      activeBucket.versionKey = executionVersionKey(execution);
      this.send(socket, {
        type: "snapshot",
        execution: executionSummaryResponse(execution),
        events: events.map(serializeEventSummary),
      });
    } catch (error) {
      this.logger?.error({ err: error, executionId }, "Failed to send execution live snapshot");
      this.removeClient(activeBucket, socket);
      if (socket.readyState === WS_OPEN) {
        socket.close(1011, "Failed to load execution");
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pollTimer);
    clearInterval(this.heartbeatTimer);
    for (const unsubscribe of this.unsubscribers) unsubscribe();

    const sockets: WebSocket[] = [];
    for (const bucket of this.buckets.values()) {
      for (const socket of bucket.clients.keys()) sockets.push(socket);
    }
    this.buckets.clear();
    for (const socket of sockets) {
      socket.removeAllListeners("message");
      socket.removeAllListeners("pong");
      socket.close(1001, "Server shutting down");
    }
  }

  private handleClientMessage(socket: WebSocket, raw: string): void {
    if (raw.length > 1024) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { type?: unknown }).type === "ping"
    ) {
      this.send(socket, { type: "pong", at: new Date().toISOString() });
    }
  }

  private scheduleSync(bucket: ExecutionBucket): void {
    if (this.closed || !this.buckets.has(bucketKey(bucket.organizationId, bucket.executionId))) {
      return;
    }
    bucket.dirty = true;
    if (!bucket.syncing) {
      void this.syncBucket(bucket);
    }
  }

  private async syncBucket(bucket: ExecutionBucket): Promise<void> {
    bucket.syncing = true;
    try {
      while (bucket.dirty && !this.closed) {
        bucket.dirty = false;
        const execution = await getExecution(
          this.database,
          bucket.organizationId,
          bucket.executionId,
        );
        if (!execution) return;
        const key = executionVersionKey(execution);
        if (key !== bucket.versionKey) {
          bucket.versionKey = key;
          this.broadcast(bucket, {
            type: "execution",
            execution: executionSummaryResponse(execution),
          });
        }
      }
    } catch (error) {
      this.logger?.error(
        { err: error, executionId: bucket.executionId },
        "Failed to sync execution state for live subscribers",
      );
    } finally {
      bucket.syncing = false;
    }
  }

  private heartbeat(): void {
    if (this.closed) return;
    for (const bucket of [...this.buckets.values()]) {
      for (const [socket, client] of [...bucket.clients.entries()]) {
        if (socket.readyState !== WS_OPEN) {
          this.removeClient(bucket, socket);
          continue;
        }
        if (!client.isAlive) {
          this.removeClient(bucket, socket);
          socket.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          socket.ping();
        } catch {
          this.removeClient(bucket, socket);
        }
      }
    }
  }

  private broadcast(bucket: ExecutionBucket, message: ExecutionLiveServerMessage): void {
    if (bucket.clients.size === 0) return;
    const serialized = JSON.stringify(message);
    for (const socket of bucket.clients.keys()) {
      if (socket.readyState !== WS_OPEN) {
        this.removeClient(bucket, socket);
        continue;
      }
      try {
        socket.send(serialized);
      } catch {
        this.removeClient(bucket, socket);
      }
    }
  }

  private send(socket: WebSocket, message: ExecutionLiveServerMessage): void {
    if (socket.readyState !== WS_OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      for (const bucket of this.buckets.values()) {
        if (bucket.clients.has(socket)) this.removeClient(bucket, socket);
      }
    }
  }

  private removeClient(bucket: ExecutionBucket, socket: WebSocket): void {
    bucket.clients.delete(socket);
    const key = bucketKey(bucket.organizationId, bucket.executionId);
    if (bucket.clients.size === 0 && this.buckets.get(key) === bucket) {
      this.buckets.delete(key);
    }
  }
}

export function extractLiveSessionToken(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  const bearerMatch = header?.match(/^Bearer (\S+)$/);
  if (bearerMatch?.[1] && isValidSessionToken(bearerMatch[1])) {
    return bearerMatch[1];
  }

  const rawProtocols = request.headers["sec-websocket-protocol"];
  const protocolsHeader = Array.isArray(rawProtocols) ? rawProtocols.join(",") : rawProtocols;
  if (!protocolsHeader) return undefined;
  const protocols = protocolsHeader
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const bearerIndex = protocols.indexOf(EXECUTION_LIVE_SUBPROTOCOL);
  const candidate = bearerIndex >= 0 ? protocols[bearerIndex + 1] : undefined;
  if (candidate && isValidSessionToken(candidate)) {
    return candidate;
  }
  return undefined;
}

export function createExecutionLiveAuthenticationHook(database: Database) {
  return async (request: FastifyRequest): Promise<void> => {
    const token = extractLiveSessionToken(request);
    if (!token) {
      await recordAuditEvent(database, { action: "auth.denied", actorUserId: null });
      throw unauthorized("Invalid or expired session");
    }

    const authentication = await authenticateSession(database, token);
    if (!authentication) {
      await recordAuditEvent(database, { action: "auth.denied", actorUserId: null });
      throw unauthorized("Invalid or expired session");
    }

    request.auth = {
      sessionId: authentication.sessionId,
      userId: authentication.user.id,
      email: authentication.user.email,
      displayName: authentication.user.displayName,
      createdAt: authentication.user.createdAt,
    };
  };
}

export interface ExecutionLiveRouteOptions {
  database: Database;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
}

export const executionLiveRoutes: FastifyPluginAsyncTypebox<ExecutionLiveRouteOptions> = async (
  app,
  options,
) => {
  const { database } = options;
  const hub = new ExecutionLiveHub({
    database,
    pollIntervalMs: options.pollIntervalMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    logger: app.log,
  });

  app.addHook("onClose", async () => {
    await hub.close();
  });

  app.get(
    "/v1/organizations/:organizationId/executions/:executionId/live",
    {
      websocket: true,
      config: { public: true },
      preHandler: [
        createExecutionLiveAuthenticationHook(database),
        async (request) => {
          const context = getAuthenticationContext(request);
          const { organizationId, executionId } = request.params as {
            organizationId: string;
            executionId: string;
          };
          await assertOrganizationRole(database, context.userId, organizationId, "member");
          const execution = await getExecution(database, organizationId, executionId);
          if (!execution) {
            throw notFound("Execution not found");
          }
        },
      ],
      schema: { hide: true, params: ExecutionParamsSchema },
    },
    (socket, request) => {
      const { organizationId, executionId } = request.params as {
        organizationId: string;
        executionId: string;
      };
      void hub.handleConnection(socket, organizationId, executionId);
    },
  );
};
