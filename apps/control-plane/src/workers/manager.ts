import { randomUUID } from "node:crypto";
import { Value } from "@sinclair/typebox/value";
import type { RawData, WebSocket } from "ws";
import type { Database } from "../db/client.ts";
import { recordAuditEvent } from "../identity/service.ts";
import type { WorkerIdentity } from "./authentication.ts";
import {
  WORKER_CLOSE_CODES,
  WORKER_HEARTBEAT_INTERVAL_SECONDS,
  WORKER_HEARTBEAT_TIMEOUT_SECONDS,
  WORKER_MESSAGE_TYPES,
  WORKER_SCHEMA_VERSION,
  WORKER_STALE_CHECK_INTERVAL_MS,
  type WorkerHeartbeatMessage,
  WorkerHeartbeatMessageSchema,
  type WorkerServerMessage,
} from "./protocol.ts";
import { markWorkerConnected, markWorkerDisconnected, markWorkerHeartbeat } from "./service.ts";

const WS_OPEN = 1;
const WS_CLOSING = 2;

export interface WorkerLogger {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
  error(payload: Record<string, unknown>, message: string): void;
}

const noopLogger: WorkerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface WorkerConnectionManagerOptions {
  heartbeatIntervalSeconds?: number;
  heartbeatTimeoutSeconds?: number;
  staleCheckIntervalMs?: number;
  logger?: WorkerLogger;
}

interface ActiveConnection {
  id: string;
  worker: WorkerIdentity;
  socket: WebSocket;
  lastHeartbeatAt: number;
  ready: Promise<void>;
}

function serverMessage<T extends WorkerServerMessage["type"]>(
  type: T,
  payload: Extract<WorkerServerMessage, { type: T }>["payload"],
): WorkerServerMessage {
  return {
    messageId: randomUUID(),
    type,
    schemaVersion: WORKER_SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    payload,
  } as WorkerServerMessage;
}

function decodeMessage(data: RawData): string | undefined {
  const value: unknown = data;
  if (typeof value === "string") {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString("utf8");
  }
  if (Array.isArray(value)) {
    return Buffer.concat(value).toString("utf8");
  }
  if (value instanceof ArrayBuffer) {
    return Buffer.from(value).toString("utf8");
  }
  return undefined;
}

export class WorkerConnectionManager {
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly heartbeatIntervalSeconds: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly logger: WorkerLogger;
  private readonly timer: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly database: Database,
    options: WorkerConnectionManagerOptions = {},
  ) {
    this.heartbeatIntervalSeconds = Math.max(
      1,
      Math.floor(options.heartbeatIntervalSeconds ?? WORKER_HEARTBEAT_INTERVAL_SECONDS),
    );
    this.heartbeatTimeoutMs =
      Math.max(1, Math.floor(options.heartbeatTimeoutSeconds ?? WORKER_HEARTBEAT_TIMEOUT_SECONDS)) *
      1000;
    this.logger = options.logger ?? noopLogger;

    const staleCheckIntervalMs = Math.max(
      25,
      Math.floor(options.staleCheckIntervalMs ?? WORKER_STALE_CHECK_INTERVAL_MS),
    );
    this.timer = setInterval(() => this.sweepStale(), staleCheckIntervalMs);
    this.timer.unref();
  }

  accept(socket: WebSocket, worker: WorkerIdentity): void {
    if (this.closed) {
      socket.close(WORKER_CLOSE_CODES.shutdown, "server shutting down");
      return;
    }

    const previous = this.connections.get(worker.id);
    let resolveReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const connection: ActiveConnection = {
      id: randomUUID(),
      worker,
      socket,
      lastHeartbeatAt: Date.now(),
      ready,
    };

    this.connections.set(worker.id, connection);
    if (previous) {
      this.closeSocket(previous, WORKER_CLOSE_CODES.replaced, "connection replaced");
    }

    socket.on("message", (data) => {
      void this.processMessage(connection, data).catch((error: unknown) => {
        this.logger.error({ err: error, workerId: worker.id }, "Worker message handling failed");
        this.closeSocket(connection, WORKER_CLOSE_CODES.internalError, "internal error");
      });
    });
    socket.on("close", () => {
      void this.handleClose(connection);
    });
    socket.on("error", (error) => {
      this.logger.warn({ err: error, workerId: worker.id }, "Worker socket error");
    });

    void this.establish(connection).finally(() => {
      resolveReady?.();
    });
  }

  closeWorker(workerId: string, code: number, reason: string): void {
    const connection = this.connections.get(workerId);
    if (!connection) {
      return;
    }

    this.connections.delete(workerId);
    this.closeSocket(connection, code, reason);
    void this.persistDisconnect(connection, "worker.disconnected");
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    clearInterval(this.timer);

    const connections = [...this.connections.values()];
    this.connections.clear();
    for (const connection of connections) {
      this.closeSocket(connection, WORKER_CLOSE_CODES.shutdown, "server shutdown");
    }

    await Promise.allSettled(
      connections.map((connection) => markWorkerDisconnected(this.database, connection.worker.id)),
    );
  }

  private async establish(connection: ActiveConnection): Promise<void> {
    try {
      const connected = await markWorkerConnected(this.database, connection.worker.id);
      if (!connected) {
        this.closeSocket(connection, WORKER_CLOSE_CODES.unavailable, "worker unavailable");
        return;
      }
      if (!this.isCurrent(connection)) {
        if (!this.connections.has(connection.worker.id)) {
          await markWorkerDisconnected(this.database, connection.worker.id);
        }
        return;
      }

      this.send(
        connection,
        serverMessage(WORKER_MESSAGE_TYPES.registered, {
          connectionId: connection.id,
          workerId: connection.worker.id,
          organizationId: connection.worker.organizationId,
          heartbeatIntervalSeconds: this.heartbeatIntervalSeconds,
          heartbeatTimeoutSeconds: Math.floor(this.heartbeatTimeoutMs / 1000),
          serverTime: new Date().toISOString(),
        }),
      );

      this.logger.info({ workerId: connection.worker.id }, "Worker connected");
      await recordAuditEvent(this.database, {
        action: "worker.connected",
        actorUserId: null,
        organizationId: connection.worker.organizationId,
        targetType: "worker",
        targetId: connection.worker.id,
      });
    } catch (error) {
      this.logger.error(
        { err: error, workerId: connection.worker.id },
        "Worker registration failed",
      );
      this.closeSocket(connection, WORKER_CLOSE_CODES.internalError, "registration failed");
    }
  }

  private async processMessage(connection: ActiveConnection, data: RawData): Promise<void> {
    await connection.ready;
    if (!this.isCurrent(connection)) {
      return;
    }

    const text = decodeMessage(data);
    if (text === undefined) {
      this.reject(connection, "INVALID_MESSAGE", "Unsupported message encoding");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.reject(connection, "INVALID_MESSAGE", "Message must be valid JSON");
      return;
    }

    if (!Value.Check(WorkerHeartbeatMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const heartbeat = parsed as WorkerHeartbeatMessage;
    const now = new Date();
    const updated = await markWorkerHeartbeat(this.database, {
      workerId: connection.worker.id,
      health: heartbeat.payload.status,
      activeExecutions: heartbeat.payload.activeExecutions,
      capabilities: heartbeat.payload.capabilities,
      now,
    });

    if (!updated) {
      this.send(
        connection,
        serverMessage(WORKER_MESSAGE_TYPES.error, {
          code: "WORKER_UNAVAILABLE",
          message: "Worker is no longer available",
        }),
      );
      this.closeSocket(connection, WORKER_CLOSE_CODES.unavailable, "worker unavailable");
      return;
    }

    connection.lastHeartbeatAt = now.getTime();
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.heartbeatAck, {
        workerId: connection.worker.id,
        serverTime: now.toISOString(),
        heartbeatTimeoutSeconds: Math.floor(this.heartbeatTimeoutMs / 1000),
      }),
    );
  }

  private async handleClose(connection: ActiveConnection): Promise<void> {
    if (!this.isCurrent(connection)) {
      return;
    }

    this.connections.delete(connection.worker.id);
    this.logger.info({ workerId: connection.worker.id }, "Worker disconnected");
    await this.persistDisconnect(connection, "worker.disconnected");
  }

  private sweepStale(): void {
    if (this.closed) {
      return;
    }

    const now = Date.now();
    for (const connection of this.connections.values()) {
      if (now - connection.lastHeartbeatAt <= this.heartbeatTimeoutMs) {
        continue;
      }

      this.connections.delete(connection.worker.id);
      this.logger.warn({ workerId: connection.worker.id }, "Worker heartbeat timed out");
      this.closeSocket(connection, WORKER_CLOSE_CODES.heartbeatTimeout, "heartbeat timeout");
      void this.persistDisconnect(connection, "worker.heartbeat_timeout");
    }
  }

  private async persistDisconnect(connection: ActiveConnection, action: string): Promise<void> {
    try {
      const disconnected = await markWorkerDisconnected(this.database, connection.worker.id);
      if (!disconnected) {
        return;
      }
      await recordAuditEvent(this.database, {
        action,
        actorUserId: null,
        organizationId: connection.worker.organizationId,
        targetType: "worker",
        targetId: connection.worker.id,
      });
    } catch (error) {
      this.logger.error(
        { err: error, workerId: connection.worker.id },
        "Failed to record worker disconnection",
      );
    }
  }

  private isCurrent(connection: ActiveConnection): boolean {
    return this.connections.get(connection.worker.id)?.id === connection.id;
  }

  private send(connection: ActiveConnection, message: WorkerServerMessage): void {
    if (connection.socket.readyState !== WS_OPEN) {
      return;
    }
    try {
      connection.socket.send(JSON.stringify(message));
    } catch (error) {
      this.logger.warn(
        { err: error, workerId: connection.worker.id },
        "Failed to send worker message",
      );
    }
  }

  private reject(connection: ActiveConnection, code: string, message: string): void {
    this.send(connection, serverMessage(WORKER_MESSAGE_TYPES.error, { code, message }));
    this.closeSocket(connection, WORKER_CLOSE_CODES.invalidMessage, "invalid message");
  }

  private closeSocket(connection: ActiveConnection, code: number, reason: string): void {
    try {
      if (connection.socket.readyState === WS_OPEN || connection.socket.readyState === WS_CLOSING) {
        connection.socket.close(code, reason);
        return;
      }
      connection.socket.terminate();
    } catch {
      connection.socket.terminate();
    }
  }
}
