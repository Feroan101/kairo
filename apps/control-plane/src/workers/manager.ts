import { randomUUID } from "node:crypto";
import type { HarnessProviderCredential } from "@kairo/contracts";
import {
  validateEventEnvelope,
  WORKER_CLOSE_CODES,
  WORKER_HEARTBEAT_INTERVAL_SECONDS,
  WORKER_HEARTBEAT_TIMEOUT_SECONDS,
  WORKER_MESSAGE_TYPES,
  WORKER_SCHEMA_VERSION,
  WORKER_STALE_CHECK_INTERVAL_MS,
  WorkerExecutionEventMessageSchema,
  type WorkerHeartbeatMessage,
  WorkerHeartbeatMessageSchema,
  WorkerJobAcceptedMessageSchema,
  type WorkerJobAssignment,
  WorkerJobCancelledMessageSchema,
  WorkerJobClaimMessageSchema,
  WorkerJobCompletedMessageSchema,
  WorkerJobFailedMessageSchema,
  WorkerJobRenewMessageSchema,
  WorkerJobRunningMessageSchema,
  type WorkerServerMessage,
} from "@kairo/contracts";
import { Value } from "@sinclair/typebox/value";
import type { RawData, WebSocket } from "ws";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import type { Database } from "../db/client.ts";
import { HttpError } from "../errors.ts";
import { recordExecutionEvent } from "../executions/events.ts";
import { applyExecutionPlanToHarnessSpec } from "../executions/harness.ts";
import { publishLiveExecutionChanged } from "../executions/live-bus.ts";
import { recordAuditEvent } from "../identity/service.ts";
import { isActiveJobStatus } from "../jobs/lifecycle.ts";
import {
  claimJob,
  expireJobLeases,
  getJobForExecution,
  type JobAssignment,
  type JobSummary,
  listActiveJobsForWorker,
  listAvailableJobsForWorker,
  renewJobLease,
  reportJobStatus,
} from "../jobs/service.ts";
import { type ProviderRuntime, resolveExecutionProvider } from "../providers/service.ts";
import type { WorkerIdentity } from "./authentication.ts";
import {
  markStaleWorkersOffline,
  markWorkerConnected,
  markWorkerDisconnected,
  markWorkerHeartbeat,
} from "./service.ts";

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
  jobLeaseDurationSeconds?: number;
  providerRuntime?: ProviderRuntime;
  logger?: WorkerLogger;
}

interface ActiveConnection {
  id: string;
  worker: WorkerIdentity;
  socket: WebSocket;
  lastHeartbeatAt: number;
  ready: Promise<void>;
  replacedExisting: boolean;
  messageQueue: Promise<void>;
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

function assignmentPayloadBase(
  assignment: JobAssignment,
): Omit<WorkerJobAssignment, "execution" | "providerCredential" | "providerCredentials"> {
  const job = assignment.job;
  if (!job.leaseId || !job.leaseExpiresAt) {
    throw new Error("Active job assignments require a lease");
  }
  return {
    jobId: job.id,
    organizationId: job.organizationId,
    executionId: job.executionId,
    agentId: job.agentId,
    task: assignment.task,
    correlationId: assignment.correlationId,
    status: job.status,
    leaseId: job.leaseId,
    leaseExpiresAt: job.leaseExpiresAt.toISOString(),
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    requiredCapabilities: job.requiredCapabilities,
    cancellationRequestedAt: job.cancellationRequestedAt?.toISOString() ?? null,
    cancellationReason: job.cancellationReason,
    generationInterruptRequestedAt: job.generationInterruptRequestedAt?.toISOString() ?? null,
    generationInterruptReason: job.generationInterruptReason,
  };
}

function jobMessageContext(parsed: unknown): { jobId?: string; leaseId?: string } {
  if (typeof parsed !== "object" || parsed === null || !("payload" in parsed)) {
    return {};
  }
  const payload = (parsed as { payload?: unknown }).payload;
  if (typeof payload !== "object" || payload === null) {
    return {};
  }
  const jobId = "jobId" in payload && typeof payload.jobId === "string" ? payload.jobId : undefined;
  const leaseId =
    "leaseId" in payload && typeof payload.leaseId === "string" ? payload.leaseId : undefined;
  return {
    ...(jobId ? { jobId } : {}),
    ...(leaseId ? { leaseId } : {}),
  };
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
  private readonly jobLeaseDurationSeconds: number | undefined;
  private readonly providerRuntime: ProviderRuntime | undefined;
  private readonly logger: WorkerLogger;
  private readonly timer: NodeJS.Timeout;
  private closed = false;
  private sweeping = false;
  private readonly establishing = new Map<string, Promise<void>>();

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
    this.jobLeaseDurationSeconds = options.jobLeaseDurationSeconds;
    this.providerRuntime = options.providerRuntime;
    this.logger = options.logger ?? noopLogger;

    const staleCheckIntervalMs = Math.max(
      25,
      Math.floor(options.staleCheckIntervalMs ?? WORKER_STALE_CHECK_INTERVAL_MS),
    );
    this.timer = setInterval(() => {
      void this.sweepStale();
    }, staleCheckIntervalMs);
    this.timer.unref();
  }

  async start(): Promise<void> {
    await this.sweepStale();
  }

  private async assignmentPayload(assignment: JobAssignment): Promise<WorkerJobAssignment> {
    const plan = assignment.executionPlan;
    const execution = applyExecutionPlanToHarnessSpec(assignment.harnessSpec, plan);
    const effectiveConfiguration: AgentConfiguration = {
      ...assignment.agentConfiguration,
      ...(plan
        ? {
            modelProvider: plan.primary.provider,
            model: plan.primary.model,
            providerConnectionId: plan.primary.providerConnectionId ?? undefined,
            modelSettings: {
              ...assignment.agentConfiguration.modelSettings,
              streamResponses:
                assignment.agentConfiguration.modelSettings?.streamResponses ??
                execution.model.streamResponses,
            },
          }
        : {}),
    };
    const credentialsByConnection = new Map<string, HarnessProviderCredential>();

    const resolveCredential = async (configuration: AgentConfiguration) => {
      const provider = configuration.modelProvider;
      const connectionId = configuration.providerConnectionId;
      if (
        !assignment.credentialInjectionAllowed ||
        !provider ||
        !connectionId ||
        !this.providerRuntime
      ) {
        return undefined;
      }
      const existing = credentialsByConnection.get(connectionId);
      if (existing) {
        return existing;
      }
      try {
        const credential = await resolveExecutionProvider(this.database, this.providerRuntime, {
          organizationId: assignment.job.organizationId,
          configuration,
        });
        if (credential) {
          credentialsByConnection.set(connectionId, credential);
        }
        return credential;
      } catch (error) {
        this.logger.warn(
          {
            err: error,
            jobId: assignment.job.id,
            executionId: assignment.job.executionId,
            organizationId: assignment.job.organizationId,
            provider,
            providerConnectionId: connectionId,
            model: configuration.model,
          },
          "Provider credential resolution failed for execution assignment",
        );
        return undefined;
      }
    };

    await resolveCredential(effectiveConfiguration);
    if (plan?.mode === "automatic") {
      for (const fallback of plan.fallbacks) {
        await resolveCredential({
          ...assignment.agentConfiguration,
          modelProvider: fallback.provider,
          model: fallback.model,
          providerConnectionId: fallback.providerConnectionId ?? undefined,
          modelSettings: assignment.agentConfiguration.modelSettings,
        });
      }
    }

    const credentials = [...credentialsByConnection.values()].slice(0, 8);
    return {
      ...assignmentPayloadBase(assignment),
      execution,
      providerCredential: credentials.length === 1 ? credentials[0] : null,
      ...(credentials.length > 1 ? { providerCredentials: credentials } : {}),
    };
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
      replacedExisting: previous !== undefined,
      messageQueue: Promise.resolve(),
    };

    this.connections.set(worker.id, connection);
    if (previous) {
      this.closeSocket(previous, WORKER_CLOSE_CODES.replaced, "connection replaced");
    }

    socket.on("message", (data) => {
      connection.messageQueue = connection.messageQueue
        .then(() => this.processMessage(connection, data))
        .catch((error: unknown) => {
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

    const prior = this.establishing.get(worker.id) ?? Promise.resolve();
    const run = prior.catch(() => undefined).then(() => this.establish(connection));
    this.establishing.set(worker.id, run);
    void run.finally(() => {
      if (this.establishing.get(worker.id) === run) {
        this.establishing.delete(worker.id);
      }
      resolveReady?.();
    });
  }

  connectionId(workerId: string): string | undefined {
    return this.connections.get(workerId)?.id;
  }

  closeWorker(workerId: string, connectionId: string, code: number, reason: string): void {
    const connection = this.connections.get(workerId);
    if (!connection || connection.id !== connectionId) {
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
      connections.map((connection) =>
        markWorkerDisconnected(this.database, {
          workerId: connection.worker.id,
          connectionId: connection.id,
        }),
      ),
    );
  }

  private async establish(connection: ActiveConnection): Promise<void> {
    try {
      const connected = await markWorkerConnected(this.database, {
        workerId: connection.worker.id,
        connectionId: connection.id,
        tokenHash: connection.worker.tokenHash,
      });
      if (!connected) {
        this.closeSocket(connection, WORKER_CLOSE_CODES.unavailable, "worker unavailable");
        return;
      }
      if (!this.isCurrent(connection)) {
        if (!this.connections.has(connection.worker.id)) {
          await markWorkerDisconnected(this.database, {
            workerId: connection.worker.id,
            connectionId: connection.id,
          });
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
      await this.restoreWorkerJobs(connection);
      await recordAuditEvent(this.database, {
        action: "worker.connected",
        actorUserId: null,
        organizationId: connection.worker.organizationId,
        targetType: "worker",
        targetId: connection.worker.id,
      });
      if (connection.replacedExisting) {
        await recordAuditEvent(this.database, {
          action: "worker.connection_replaced",
          actorUserId: null,
          organizationId: connection.worker.organizationId,
          targetType: "worker",
          targetId: connection.worker.id,
        });
      }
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

    const type =
      typeof parsed === "object" && parsed !== null && "type" in parsed
        ? (parsed as { type?: unknown }).type
        : undefined;

    try {
      if (type === WORKER_MESSAGE_TYPES.heartbeat) {
        await this.handleHeartbeat(connection, parsed);
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobClaim) {
        await this.handleJobClaim(connection, parsed);
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobRenew) {
        await this.handleJobRenew(connection, parsed);
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobAccepted) {
        await this.handleJobStatus(connection, parsed, "accepted");
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobRunning) {
        await this.handleJobStatus(connection, parsed, "running");
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobCompleted) {
        await this.handleJobStatus(connection, parsed, "completed");
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobFailed) {
        await this.handleJobFailed(connection, parsed);
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.jobCancelled) {
        await this.handleJobCancelled(connection, parsed);
        return;
      }
      if (type === WORKER_MESSAGE_TYPES.executionEvent) {
        await this.handleExecutionEvent(connection, parsed);
        return;
      }
    } catch (error) {
      if (error instanceof HttpError) {
        this.sendError(connection, error.code, error.message, jobMessageContext(parsed));
        return;
      }
      throw error;
    }

    this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
  }

  private async handleHeartbeat(connection: ActiveConnection, parsed: unknown): Promise<void> {
    if (!Value.Check(WorkerHeartbeatMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const heartbeat = parsed as WorkerHeartbeatMessage;
    const now = new Date();
    const updated = await markWorkerHeartbeat(this.database, {
      workerId: connection.worker.id,
      connectionId: connection.id,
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

  private async handleJobClaim(connection: ActiveConnection, parsed: unknown): Promise<void> {
    if (!Value.Check(WorkerJobClaimMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const message = parsed as unknown as { payload: { jobId?: string } };
    const assignment = await claimJob(this.database, {
      organizationId: connection.worker.organizationId,
      workerId: connection.worker.id,
      connectionId: connection.id,
      jobId: message.payload.jobId,
      leaseDurationSeconds: this.jobLeaseDurationSeconds,
    });
    if (!assignment) {
      this.sendError(connection, "NO_JOB_AVAILABLE", "No eligible job is available");
      return;
    }
    publishLiveExecutionChanged({
      organizationId: assignment.job.organizationId,
      executionId: assignment.job.executionId,
    });

    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.jobClaimed, await this.assignmentPayload(assignment)),
    );
  }

  private async handleJobRenew(connection: ActiveConnection, parsed: unknown): Promise<void> {
    if (!Value.Check(WorkerJobRenewMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const message = parsed as unknown as { payload: { jobId: string; leaseId: string } };
    const job = await renewJobLease(this.database, {
      organizationId: connection.worker.organizationId,
      workerId: connection.worker.id,
      connectionId: connection.id,
      jobId: message.payload.jobId,
      leaseId: message.payload.leaseId,
      leaseDurationSeconds: this.jobLeaseDurationSeconds,
    });
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.jobRenewed, {
        jobId: job.id,
        leaseId: job.leaseId ?? message.payload.leaseId,
        leaseExpiresAt: job.leaseExpiresAt?.toISOString() ?? new Date().toISOString(),
        serverTime: new Date().toISOString(),
      }),
    );
  }

  private async handleJobStatus(
    connection: ActiveConnection,
    parsed: unknown,
    to: "accepted" | "running" | "completed",
  ): Promise<void> {
    const schema =
      to === "accepted"
        ? WorkerJobAcceptedMessageSchema
        : to === "running"
          ? WorkerJobRunningMessageSchema
          : WorkerJobCompletedMessageSchema;
    if (!Value.Check(schema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const message = parsed as unknown as { payload: { jobId: string; leaseId: string } };
    const result = await reportJobStatus(this.database, {
      organizationId: connection.worker.organizationId,
      workerId: connection.worker.id,
      connectionId: connection.id,
      jobId: message.payload.jobId,
      leaseId: message.payload.leaseId,
      to,
    });
    publishLiveExecutionChanged({
      organizationId: result.job.organizationId,
      executionId: result.job.executionId,
    });
    this.sendJobUpdated(connection, result.job);
  }

  private async handleJobFailed(connection: ActiveConnection, parsed: unknown): Promise<void> {
    if (!Value.Check(WorkerJobFailedMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const message = parsed as unknown as {
      payload: { jobId: string; leaseId: string; failureCode: string; retryable?: boolean };
    };
    const result = await reportJobStatus(this.database, {
      organizationId: connection.worker.organizationId,
      workerId: connection.worker.id,
      connectionId: connection.id,
      jobId: message.payload.jobId,
      leaseId: message.payload.leaseId,
      to: "failed",
      failureCode: message.payload.failureCode,
      retryable: message.payload.retryable,
    });
    publishLiveExecutionChanged({
      organizationId: result.job.organizationId,
      executionId: result.job.executionId,
    });
    this.sendJobUpdated(connection, result.job);
    if (result.retried) {
      this.broadcastJobAvailable(result.job);
    }
  }

  private async handleJobCancelled(connection: ActiveConnection, parsed: unknown): Promise<void> {
    if (!Value.Check(WorkerJobCancelledMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const message = parsed as unknown as {
      payload: { jobId: string; leaseId: string; reason?: string };
    };
    const result = await reportJobStatus(this.database, {
      organizationId: connection.worker.organizationId,
      workerId: connection.worker.id,
      connectionId: connection.id,
      jobId: message.payload.jobId,
      leaseId: message.payload.leaseId,
      to: "cancelled",
      reason: message.payload.reason,
    });
    publishLiveExecutionChanged({
      organizationId: result.job.organizationId,
      executionId: result.job.executionId,
    });
    this.sendJobUpdated(connection, result.job);
  }

  private async handleExecutionEvent(connection: ActiveConnection, parsed: unknown): Promise<void> {
    if (!Value.Check(WorkerExecutionEventMessageSchema, parsed)) {
      this.reject(connection, "INVALID_MESSAGE", "Message does not match the worker protocol");
      return;
    }

    const message = parsed as unknown as {
      payload: {
        jobId: string;
        leaseId: string;
        event: Record<string, unknown>;
      };
    };
    const validated = validateEventEnvelope(message.payload.event);
    if (!validated.valid) {
      this.reject(connection, "INVALID_MESSAGE", "Execution event does not match the event schema");
      return;
    }

    await recordExecutionEvent(this.database, {
      organizationId: connection.worker.organizationId,
      workerId: connection.worker.id,
      jobId: message.payload.jobId,
      leaseId: message.payload.leaseId,
      event: validated.value,
    });
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.executionEventAck, {
        jobId: message.payload.jobId,
        leaseId: message.payload.leaseId,
        eventId: validated.value.eventId,
      }),
    );
  }

  private sendJobUpdated(connection: ActiveConnection, job: JobSummary): void {
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.jobUpdated, {
        jobId: job.id,
        status: job.status,
        leaseId: job.leaseId,
        attempt: job.attempt,
        updatedAt: job.updatedAt.toISOString(),
        finishedAt: job.finishedAt?.toISOString() ?? null,
        failureCode: job.failureCode,
        cancellationRequestedAt: job.cancellationRequestedAt?.toISOString() ?? null,
        generationInterruptRequestedAt: job.generationInterruptRequestedAt?.toISOString() ?? null,
      }),
    );
  }

  private sendGenerationInterrupt(connection: ActiveConnection, job: JobSummary): void {
    if (!isActiveJobStatus(job.status) || !job.generationInterruptRequestedAt || !job.leaseId) {
      return;
    }
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.generationInterrupt, {
        jobId: job.id,
        leaseId: job.leaseId,
        reason: job.generationInterruptReason,
        requestedAt: job.generationInterruptRequestedAt.toISOString(),
      }),
    );
  }

  private async restoreWorkerJobs(connection: ActiveConnection): Promise<void> {
    try {
      const assignments = await listActiveJobsForWorker(this.database, {
        workerId: connection.worker.id,
        organizationId: connection.worker.organizationId,
      });
      for (const assignment of assignments) {
        this.send(
          connection,
          serverMessage(WORKER_MESSAGE_TYPES.jobAssigned, await this.assignmentPayload(assignment)),
        );
        if (assignment.job.cancellationRequestedAt && assignment.job.leaseId) {
          this.send(
            connection,
            serverMessage(WORKER_MESSAGE_TYPES.jobCancel, {
              jobId: assignment.job.id,
              leaseId: assignment.job.leaseId,
              reason: assignment.job.cancellationReason,
              requestedAt: assignment.job.cancellationRequestedAt.toISOString(),
            }),
          );
        }
        this.sendGenerationInterrupt(connection, assignment.job);
      }

      const available = await listAvailableJobsForWorker(this.database, {
        organizationId: connection.worker.organizationId,
        workerId: connection.worker.id,
      });
      for (const job of available) {
        this.sendJobAvailable(connection, job);
      }
    } catch (error) {
      this.logger.error(
        { err: error, workerId: connection.worker.id },
        "Failed to restore worker jobs",
      );
    }
  }

  broadcastJobAvailable(job: JobSummary): void {
    if (job.status !== "queued") {
      return;
    }
    for (const connection of this.connections.values()) {
      if (connection.worker.organizationId === job.organizationId) {
        this.sendJobAvailable(connection, job);
      }
    }
  }

  private sendJobAvailable(connection: ActiveConnection, job: JobSummary): void {
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.jobAvailable, {
        jobId: job.id,
        organizationId: job.organizationId,
        executionId: job.executionId,
        agentId: job.agentId,
        requiredCapabilities: job.requiredCapabilities,
        createdAt: job.createdAt.toISOString(),
      }),
    );
  }

  async notifyExecutionCancellation(organizationId: string, executionId: string): Promise<void> {
    const job = await getJobForExecution(this.database, organizationId, executionId);
    if (!job?.cancellationRequestedAt || !job.leaseId || !job.workerId) {
      return;
    }
    const connection = this.connections.get(job.workerId);
    if (!connection) {
      return;
    }
    this.send(
      connection,
      serverMessage(WORKER_MESSAGE_TYPES.jobCancel, {
        jobId: job.id,
        leaseId: job.leaseId,
        reason: job.cancellationReason,
        requestedAt: job.cancellationRequestedAt.toISOString(),
      }),
    );
  }

  async notifyGenerationInterrupt(organizationId: string, executionId: string): Promise<void> {
    const job = await getJobForExecution(this.database, organizationId, executionId);
    if (!job?.workerId) {
      return;
    }
    const connection = this.connections.get(job.workerId);
    if (!connection) {
      return;
    }
    this.sendGenerationInterrupt(connection, job);
  }

  private sendError(
    connection: ActiveConnection,
    code: string,
    message: string,
    context: { jobId?: string; leaseId?: string } = {},
  ): void {
    this.send(connection, serverMessage(WORKER_MESSAGE_TYPES.error, { code, message, ...context }));
  }

  private async handleClose(connection: ActiveConnection): Promise<void> {
    if (!this.isCurrent(connection)) {
      return;
    }

    this.connections.delete(connection.worker.id);
    this.logger.info({ workerId: connection.worker.id }, "Worker disconnected");
    await this.persistDisconnect(connection, "worker.disconnected");
  }

  private async sweepStale(): Promise<void> {
    if (this.closed || this.sweeping) {
      return;
    }

    this.sweeping = true;
    try {
      const stale = await markStaleWorkersOffline(this.database, {
        timeoutMs: this.heartbeatTimeoutMs,
      });
      for (const worker of stale) {
        const connection = this.connections.get(worker.id);
        if (connection) {
          this.connections.delete(worker.id);
          this.closeSocket(connection, WORKER_CLOSE_CODES.heartbeatTimeout, "heartbeat timeout");
        }
        this.logger.warn({ workerId: worker.id }, "Worker heartbeat timed out");
        await recordAuditEvent(this.database, {
          action: "worker.heartbeat_timeout",
          actorUserId: null,
          organizationId: worker.organizationId,
          targetType: "worker",
          targetId: worker.id,
        });
      }

      const expired = await expireJobLeases(this.database);
      for (const result of expired) {
        this.logger.warn(
          { jobId: result.job.id, workerId: result.previousWorkerId, outcome: result.outcome },
          "Job lease expired",
        );
        if (result.outcome === "requeued") {
          this.broadcastJobAvailable(result.job);
        }
      }
    } catch (error) {
      this.logger.error({ err: error }, "Worker stale-state reconciliation failed");
    } finally {
      this.sweeping = false;
    }
  }

  private async persistDisconnect(connection: ActiveConnection, action: string): Promise<void> {
    try {
      const disconnected = await markWorkerDisconnected(this.database, {
        workerId: connection.worker.id,
        connectionId: connection.id,
      });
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
