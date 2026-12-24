import { randomUUID } from "node:crypto";
import {
  type HarnessEventEnvelope,
  WORKER_CLOSE_CODES,
  WORKER_MESSAGE_TYPES,
  WORKER_SCHEMA_VERSION,
  type WorkerCapabilities,
  type WorkerInboundMessage,
  type WorkerJobAssignment,
  type WorkerServerMessage,
  WorkerServerMessageSchema,
} from "@kairo/contracts";
import { Value } from "@sinclair/typebox/value";
import type { WorkerConfig } from "./config.ts";
import type { ContainerExit, ContainerManager } from "./container-manager.ts";
import { errorMessage, RuntimeError } from "./runtime/errors.ts";
import type { RuntimeBackend, RuntimeInfo } from "./runtime/types.ts";
import type { ControlPlaneTransport, TransportCloseInfo, TransportLogger } from "./transport.ts";

interface ActiveJob {
  assignment: WorkerJobAssignment;
  launching: boolean;
  cancelling: boolean;
  pendingInterrupt?: { reason: string | null; requestedAt: string };
}

interface ExecutionEventDelivery {
  leaseId: string;
  pending: Map<string, HarnessEventEnvelope>;
  sent: Set<string>;
}

export interface WorkerAgentOptions {
  config: WorkerConfig;
  transport: ControlPlaneTransport;
  runtime: RuntimeBackend;
  containers: ContainerManager;
  logger: TransportLogger;
}

function workerMessage<T extends WorkerInboundMessage["type"]>(
  type: T,
  payload: Extract<WorkerInboundMessage, { type: T }>["payload"],
): Extract<WorkerInboundMessage, { type: T }> {
  return {
    messageId: randomUUID(),
    type,
    schemaVersion: WORKER_SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    payload,
  } as Extract<WorkerInboundMessage, { type: T }>;
}

function failureReason(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return value.slice(0, 500);
}

function failureCode(error: unknown): string {
  if (error instanceof RuntimeError) {
    return error.code;
  }
  return "CONTAINER_OPERATION_FAILED";
}

function harnessFailureCode(code: string | undefined): string {
  const normalized = code
    ?.toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .slice(0, 64);
  return normalized && /^[A-Z]/.test(normalized) ? normalized : "HARNESS_FAILURE";
}

function isRetryable(error: unknown): boolean {
  return error instanceof RuntimeError ? error.retryable : true;
}

function isTerminalStatus(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function isLeaseLossCode(code: string): boolean {
  return (
    code === "LEASE_EXPIRED" ||
    code === "JOB_NOT_ACTIVE" ||
    code === "INVALID_TRANSITION" ||
    code === "JOB_UPDATE_CONFLICT" ||
    code === "LEASE_RENEWAL_CONFLICT"
  );
}

export class WorkerAgent {
  private readonly config: WorkerConfig;
  private readonly transport: ControlPlaneTransport;
  private readonly runtime: RuntimeBackend;
  private readonly containers: ContainerManager;
  private readonly logger: TransportLogger;
  private readonly active = new Map<string, ActiveJob>();
  private readonly executionEventDeliveries = new Map<string, ExecutionEventDelivery>();
  private readonly pendingClaims = new Map<string, NodeJS.Timeout>();
  private readonly deferredAvailable = new Set<string>();
  private readonly stopped: Promise<void>;
  private resolveStopped: (() => void) | undefined;
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private leaseTimer: NodeJS.Timeout | undefined;
  private reconcileTimer: NodeJS.Timeout | undefined;
  private runtimeInfo: RuntimeInfo | undefined;
  private runtimeHealthy = false;
  private registered = false;
  private workerId: string | undefined;
  private organizationId: string | undefined;
  private terminating = false;
  private shutDown = false;

  constructor(options: WorkerAgentOptions) {
    this.config = options.config;
    this.transport = options.transport;
    this.runtime = options.runtime;
    this.containers = options.containers;
    this.logger = options.logger;
    this.stopped = new Promise<void>((resolve) => {
      this.resolveStopped = resolve;
    });
  }

  async start(): Promise<void> {
    this.transport.onMessage((text) => {
      void this.handleRawMessage(text);
    });
    this.transport.onClose((info) => {
      void this.handleClose(info);
    });
    void this.refreshRuntime();
    this.transport.start();
    await this.stopped;
  }

  async stop(): Promise<void> {
    if (this.shutDown) {
      return;
    }
    this.shutDown = true;
    this.clearTimers();
    this.clearPendingClaims();
    this.deferredAvailable.clear();
    const workerId = this.workerId;
    for (const [jobId, job] of this.active) {
      this.sendFailed(job.assignment, "WORKER_SHUTDOWN", "Worker is shutting down", true);
      try {
        await this.containers.stop(jobId, "shutdown", workerId ?? "unknown", {
          emit: false,
        });
      } catch (error) {
        this.logger.error(
          { err: error, jobId, executionId: job.assignment.executionId },
          "Failed to stop container during worker shutdown",
        );
      }
    }
    this.active.clear();
    this.executionEventDeliveries.clear();
    await this.containers.close();
    await this.transport.stop();
    this.resolveStopped?.();
  }

  private async refreshRuntime(): Promise<void> {
    try {
      const info = await this.runtime.info();
      this.runtimeInfo = info;
      if (!this.runtimeHealthy) {
        this.logger.info(
          { runtime: info.runtime, version: info.version },
          "Container runtime is available",
        );
      }
      this.runtimeHealthy = true;
      this.drainDeferredAvailable();
    } catch (error) {
      if (this.runtimeHealthy) {
        this.logger.error({ err: error }, "Container runtime became unavailable");
      }
      this.runtimeHealthy = false;
      this.runtimeInfo = undefined;
    }
  }

  private async handleRawMessage(text: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.logger.error({}, "Control plane sent invalid JSON");
      this.transport.close(WORKER_CLOSE_CODES.invalidMessage, "invalid control-plane message");
      return;
    }

    if (!Value.Check(WorkerServerMessageSchema, parsed)) {
      this.logger.error({}, "Control plane sent a message outside the worker protocol");
      this.transport.close(WORKER_CLOSE_CODES.invalidMessage, "invalid control-plane message");
      return;
    }

    const message = parsed as WorkerServerMessage;
    try {
      switch (message.type) {
        case WORKER_MESSAGE_TYPES.registered:
          this.handleRegistered(message);
          return;
        case WORKER_MESSAGE_TYPES.heartbeatAck:
          return;
        case WORKER_MESSAGE_TYPES.executionEventAck:
          this.handleExecutionEventAck(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.error:
          await this.handleError(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.jobAvailable:
          this.handleAvailable(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.jobAssigned:
          await this.handleAssigned(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.jobClaimed:
          this.clearPendingClaim(message.payload.jobId);
          await this.handleAssigned(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.jobRenewed:
          this.handleRenewed(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.jobUpdated:
          await this.handleUpdated(message.payload);
          return;
        case WORKER_MESSAGE_TYPES.jobCancel:
          await this.handleCancellation(
            message.payload.jobId,
            message.payload.leaseId,
            message.payload.reason ?? "cancellation requested",
          );
          return;
        case WORKER_MESSAGE_TYPES.generationInterrupt:
          await this.handleGenerationInterrupt(message.payload);
          return;
      }
    } catch (error) {
      this.logger.error(
        { err: error, type: message.type },
        "Failed to process a control-plane message",
      );
      this.transport.close(WORKER_CLOSE_CODES.internalError, "worker message processing failed");
    }
  }

  private handleRegistered(
    message: Extract<WorkerServerMessage, { type: "worker.registered" }>,
  ): void {
    this.registered = true;
    this.workerId = message.payload.workerId;
    this.organizationId = message.payload.organizationId;
    this.logger.info(
      {
        workerId: this.workerId,
        organizationId: this.organizationId,
        connectionId: message.payload.connectionId,
      },
      "Worker registered with the control plane",
    );
    this.armHeartbeat(message.payload.heartbeatIntervalSeconds);
    this.armLeaseRenewal();
    this.scheduleReconciliation();
    for (const delivery of this.executionEventDeliveries.values()) {
      delivery.sent.clear();
    }
    this.flushAllExecutionEvents();
    void this.sendHeartbeat();
  }

  private handleAvailable(
    message: Extract<WorkerServerMessage, { type: "worker.job.available" }>["payload"],
  ): void {
    if (this.shutDown || !this.registered || this.terminating) {
      return;
    }
    if (this.active.has(message.jobId) || this.pendingClaims.has(message.jobId)) {
      return;
    }
    if (!this.runtimeHealthy) {
      this.deferredAvailable.add(message.jobId);
      return;
    }
    this.claimJob(message.jobId);
  }

  private claimJob(jobId: string): void {
    if (this.active.has(jobId) || this.pendingClaims.has(jobId)) {
      return;
    }
    if (this.active.size + this.pendingClaims.size >= this.config.maxConcurrentExecutions) {
      this.deferredAvailable.add(jobId);
      return;
    }
    this.deferredAvailable.delete(jobId);
    const timer = setTimeout(() => {
      this.pendingClaims.delete(jobId);
      this.drainDeferredAvailable();
    }, 20_000);
    timer.unref();
    this.pendingClaims.set(jobId, timer);
    const sent = this.transport.send(workerMessage(WORKER_MESSAGE_TYPES.jobClaim, { jobId }));
    if (!sent) {
      this.clearPendingClaim(jobId);
    }
  }

  private drainDeferredAvailable(): void {
    if (
      this.shutDown ||
      this.terminating ||
      !this.registered ||
      !this.runtimeHealthy ||
      this.deferredAvailable.size === 0
    ) {
      return;
    }
    for (const jobId of [...this.deferredAvailable]) {
      if (this.active.size + this.pendingClaims.size >= this.config.maxConcurrentExecutions) {
        return;
      }
      this.deferredAvailable.delete(jobId);
      this.claimJob(jobId);
    }
  }

  private async handleAssigned(assignment: WorkerJobAssignment): Promise<void> {
    if (this.terminating || this.shutDown) {
      return;
    }
    this.clearPendingClaim(assignment.jobId);
    let existing = this.active.get(assignment.jobId);
    if (existing && existing.assignment.attempt !== assignment.attempt) {
      this.active.delete(assignment.jobId);
      this.clearExecutionEventDelivery(assignment.jobId);
      try {
        await this.containers.stop(assignment.jobId, "orphan", this.workerId ?? "", {
          emit: false,
        });
      } catch (error) {
        this.logger.error(
          {
            err: error,
            jobId: assignment.jobId,
            executionId: assignment.executionId,
            attempt: existing.assignment.attempt,
          },
          "Failed to stop a container from a previous execution attempt",
        );
      }
      existing = undefined;
    }
    if (existing) {
      const delivery = this.executionEventDeliveries.get(assignment.jobId);
      if (delivery && delivery.leaseId !== assignment.leaseId) {
        this.clearExecutionEventDelivery(assignment.jobId);
      }
      existing.assignment = assignment;
      if (assignment.status === "claimed") {
        this.sendAccepted(assignment);
      }
      if (assignment.cancellationRequestedAt) {
        await this.handleCancellation(
          assignment.jobId,
          assignment.leaseId,
          assignment.cancellationReason ?? "cancellation requested",
        );
      } else if (existing.launching) {
        this.queueGenerationInterrupt(existing, assignment);
      } else {
        if (assignment.generationInterruptRequestedAt) {
          await this.requestGenerationInterrupt(assignment, {
            requestedAt: assignment.generationInterruptRequestedAt,
            reason: assignment.generationInterruptReason ?? null,
          });
        }
        await this.ensureAssignment(assignment);
      }
      return;
    }

    if (this.active.size >= this.config.maxConcurrentExecutions) {
      this.sendFailed(assignment, "WORKER_CAPACITY_EXCEEDED", "Worker capacity is exhausted", true);
      return;
    }

    const staleDelivery = this.executionEventDeliveries.get(assignment.jobId);
    if (staleDelivery && staleDelivery.leaseId !== assignment.leaseId) {
      this.clearExecutionEventDelivery(assignment.jobId);
    }
    const active: ActiveJob = {
      assignment,
      launching: true,
      cancelling: false,
    };
    this.active.set(assignment.jobId, active);

    if (assignment.cancellationRequestedAt) {
      active.launching = false;
      await this.handleCancellation(
        assignment.jobId,
        assignment.leaseId,
        assignment.cancellationReason ?? "cancellation requested",
      );
      return;
    }

    this.queueGenerationInterrupt(active, assignment);

    if (assignment.status === "claimed") {
      this.sendAccepted(assignment);
    }

    await this.ensureAssignment(assignment);
  }

  private async ensureAssignment(assignment: WorkerJobAssignment): Promise<void> {
    const allowCreate = assignment.status === "claimed" || assignment.status === "accepted";
    try {
      const result = await this.containers.ensure(assignment, this.workerId ?? "", {
        allowCreate,
      });
      const active = this.active.get(assignment.jobId);
      if (this.terminating || this.shutDown || !active) {
        this.active.delete(assignment.jobId);
        try {
          await this.containers.stop(assignment.jobId, "shutdown", this.workerId ?? "", {
            emit: false,
          });
        } catch (error) {
          this.logger.error(
            { err: error, jobId: assignment.jobId },
            "Failed to stop container during worker shutdown",
          );
        }
        return;
      }
      if (active.cancelling) {
        active.launching = false;
        try {
          await this.containers.stop(assignment.jobId, "cancelled", this.workerId ?? "", {
            emit: false,
          });
        } catch (error) {
          this.logger.error(
            { err: error, jobId: assignment.jobId },
            "Failed to stop container after deferred cancellation",
          );
          return;
        }
        this.active.delete(assignment.jobId);
        this.sendCancelled(active.assignment, active.assignment.cancellationReason);
        this.drainDeferredAvailable();
        return;
      }
      if (result.kind === "exited") {
        this.active.delete(assignment.jobId);
        this.reportContainerExit(result.exit, assignment);
        this.drainDeferredAvailable();
        return;
      }
      active.launching = false;
      active.assignment = { ...active.assignment, status: "running" };
      this.sendRunning(active.assignment);
      await this.flushPendingGenerationInterrupt(active);
    } catch (error) {
      const active = this.active.get(assignment.jobId);
      this.active.delete(assignment.jobId);
      this.logger.error(
        {
          err: error,
          jobId: assignment.jobId,
          executionId: assignment.executionId,
          organizationId: assignment.organizationId,
          agentId: assignment.agentId,
          containerId: undefined,
        },
        "Execution container launch failed",
      );
      if (active?.cancelling) {
        this.sendCancelled(active.assignment, active.assignment.cancellationReason);
      } else if (!this.terminating && !this.shutDown && active) {
        this.sendFailed(
          assignment,
          failureCode(error),
          failureReason(errorMessage(error)),
          isRetryable(error),
        );
      }
      this.drainDeferredAvailable();
    }
  }

  private handleRenewed(
    payload: Extract<WorkerServerMessage, { type: "worker.job.renewed" }>["payload"],
  ): void {
    const active = this.active.get(payload.jobId);
    if (!active || active.assignment.leaseId !== payload.leaseId) {
      return;
    }
    active.assignment = {
      ...active.assignment,
      leaseId: payload.leaseId,
      leaseExpiresAt: payload.leaseExpiresAt,
    };
  }

  private async handleUpdated(
    payload: Extract<WorkerServerMessage, { type: "worker.job.updated" }>["payload"],
  ): Promise<void> {
    const active = this.active.get(payload.jobId);
    if (!active) {
      return;
    }
    const ownsUpdate =
      payload.leaseId === null
        ? active.assignment.attempt === payload.attempt
        : active.assignment.leaseId === payload.leaseId;
    if (!ownsUpdate) {
      return;
    }
    if (payload.status === "accepted" || payload.status === "running") {
      active.assignment = { ...active.assignment, status: payload.status };
      if (payload.generationInterruptRequestedAt) {
        await this.requestGenerationInterrupt(active.assignment, {
          requestedAt: payload.generationInterruptRequestedAt,
          reason: null,
        });
      }
      return;
    }
    if (payload.status !== "queued" && !isTerminalStatus(payload.status)) {
      if (payload.generationInterruptRequestedAt) {
        await this.requestGenerationInterrupt(active.assignment, {
          requestedAt: payload.generationInterruptRequestedAt,
          reason: null,
        });
      }
      return;
    }
    this.clearExecutionEventDelivery(payload.jobId);
    try {
      await this.containers.stop(payload.jobId, "cancelled", this.workerId ?? "", {
        emit: false,
      });
    } catch (error) {
      this.logger.error(
        { err: error, jobId: payload.jobId, executionId: active.assignment.executionId },
        "Failed to stop container after terminal job update",
      );
      return;
    }
    this.active.delete(payload.jobId);
    this.drainDeferredAvailable();
  }

  private async handleGenerationInterrupt(
    payload: Extract<
      WorkerServerMessage,
      { type: "worker.execution.generation_interrupt" }
    >["payload"],
  ): Promise<void> {
    const active = this.active.get(payload.jobId);
    if (!active || active.assignment.leaseId !== payload.leaseId) {
      return;
    }
    await this.requestGenerationInterrupt(active.assignment, {
      requestedAt: payload.requestedAt,
      reason: payload.reason ?? null,
    });
  }

  private queueGenerationInterrupt(active: ActiveJob, assignment: WorkerJobAssignment): void {
    if (!assignment.generationInterruptRequestedAt) {
      return;
    }
    if (
      active.assignment.generationInterruptRequestedAt ===
        assignment.generationInterruptRequestedAt ||
      active.pendingInterrupt?.requestedAt === assignment.generationInterruptRequestedAt
    ) {
      return;
    }
    active.pendingInterrupt = {
      requestedAt: assignment.generationInterruptRequestedAt,
      reason: assignment.generationInterruptReason ?? null,
    };
  }

  private async flushPendingGenerationInterrupt(active: ActiveJob): Promise<void> {
    const pending = active.pendingInterrupt;
    if (!pending) {
      return;
    }
    const delivered = await this.requestGenerationInterrupt(active.assignment, pending);
    if (delivered) {
      active.pendingInterrupt = undefined;
    }
  }

  private async requestGenerationInterrupt(
    assignment: WorkerJobAssignment,
    interrupt: { requestedAt: string; reason: string | null },
  ): Promise<boolean> {
    const active = this.active.get(assignment.jobId);
    if (active?.launching) {
      this.queueGenerationInterrupt(active, {
        ...assignment,
        generationInterruptRequestedAt: interrupt.requestedAt,
        generationInterruptReason: interrupt.reason,
      });
      return false;
    }
    if (active?.assignment.generationInterruptRequestedAt === interrupt.requestedAt) {
      return true;
    }
    try {
      const delivered = await this.containers.interruptGeneration(assignment.jobId, {
        commandId: `interrupt:${assignment.jobId}:${interrupt.requestedAt}`,
        requestedAt: interrupt.requestedAt,
        reason: interrupt.reason,
      });
      if (delivered && active) {
        active.assignment = {
          ...active.assignment,
          generationInterruptRequestedAt: interrupt.requestedAt,
          generationInterruptReason: interrupt.reason,
        };
      }
      return delivered;
    } catch (error) {
      this.logger.error(
        { err: error, jobId: assignment.jobId, executionId: assignment.executionId },
        "Failed to request harness generation interrupt",
      );
      return false;
    }
  }

  private async handleCancellation(jobId: string, leaseId: string, reason: string): Promise<void> {
    const active = this.active.get(jobId);
    if (active && active.assignment.leaseId !== leaseId) {
      this.logger.warn(
        { jobId, leaseId, activeLeaseId: active.assignment.leaseId },
        "Ignoring cancellation for a stale job lease",
      );
      return;
    }
    if (!active) {
      try {
        await this.containers.stop(jobId, "cancelled", this.workerId ?? "", {
          emit: false,
        });
      } catch (error) {
        this.logger.error({ err: error, jobId }, "Failed to stop container after cancellation");
        return;
      }
      this.transport.send(
        workerMessage(WORKER_MESSAGE_TYPES.jobCancelled, {
          jobId,
          leaseId,
          reason: failureReason(reason),
        }),
      );
      return;
    }

    active.cancelling = true;
    active.assignment = {
      ...active.assignment,
      leaseId,
      cancellationRequestedAt: new Date().toISOString(),
      cancellationReason: reason,
    };
    if (active.launching) {
      return;
    }
    try {
      await this.containers.stop(jobId, "cancelled", this.workerId ?? "", {
        emit: false,
      });
    } catch (error) {
      this.logger.error(
        { err: error, jobId, executionId: active.assignment.executionId },
        "Failed to stop container after cancellation",
      );
      return;
    }
    this.active.delete(jobId);
    this.sendCancelled(active.assignment, reason);
    this.drainDeferredAvailable();
  }

  handleContainerExit(exit: ContainerExit): void {
    const active = this.active.get(exit.jobId);
    if (!active) {
      return;
    }
    this.active.delete(exit.jobId);
    this.reportContainerExit(exit, active.assignment);
    this.drainDeferredAvailable();
  }

  handleExecutionEvent(jobId: string, event: HarnessEventEnvelope): void {
    const active = this.active.get(jobId);
    if (!active) {
      return;
    }
    if (
      event.type === "execution.generation.interrupted" ||
      event.type === "execution.generation.resumed"
    ) {
      active.assignment = {
        ...active.assignment,
        generationInterruptRequestedAt: null,
        generationInterruptReason: null,
      };
      if (event.type === "execution.generation.resumed") {
        active.pendingInterrupt = undefined;
      }
    }
    let delivery = this.executionEventDeliveries.get(jobId);
    if (delivery && delivery.leaseId !== active.assignment.leaseId) {
      this.executionEventDeliveries.delete(jobId);
      delivery = undefined;
    }
    if (!delivery) {
      delivery = {
        leaseId: active.assignment.leaseId,
        pending: new Map(),
        sent: new Set(),
      };
      this.executionEventDeliveries.set(jobId, delivery);
    }
    if (delivery.pending.has(event.eventId)) {
      this.flushExecutionEvents(jobId);
      return;
    }
    delivery.pending.set(event.eventId, event);
    this.flushExecutionEvents(jobId);
  }

  private handleExecutionEventAck(
    payload: Extract<WorkerServerMessage, { type: "worker.execution.event.ack" }>["payload"],
  ): void {
    const delivery = this.executionEventDeliveries.get(payload.jobId);
    if (!delivery || delivery.leaseId !== payload.leaseId) {
      return;
    }
    this.containers.acknowledgeEvent(payload.jobId, payload.eventId);
    delivery.pending.delete(payload.eventId);
    delivery.sent.delete(payload.eventId);
    if (delivery.pending.size === 0) {
      this.executionEventDeliveries.delete(payload.jobId);
    }
  }

  private flushExecutionEvents(jobId: string): void {
    const delivery = this.executionEventDeliveries.get(jobId);
    if (!delivery) {
      return;
    }
    for (const [eventId, event] of delivery.pending) {
      if (delivery.sent.has(eventId)) {
        continue;
      }
      const sent = this.transport.send(
        workerMessage(WORKER_MESSAGE_TYPES.executionEvent, {
          jobId,
          leaseId: delivery.leaseId,
          event,
        }),
      );
      if (!sent) {
        return;
      }
      delivery.sent.add(eventId);
    }
  }

  private flushAllExecutionEvents(): void {
    for (const jobId of this.executionEventDeliveries.keys()) {
      this.flushExecutionEvents(jobId);
    }
  }

  private clearExecutionEventDelivery(jobId: string): void {
    this.executionEventDeliveries.delete(jobId);
  }

  private reportContainerExit(exit: ContainerExit, assignment: WorkerJobAssignment): void {
    if (exit.reason === "cancelled" || exit.reason === "shutdown" || exit.reason === "orphan") {
      return;
    }

    if (exit.reason === "timeout") {
      this.sendFailed(assignment, "CONTAINER_TIMEOUT", "Execution timed out", true);
      return;
    }
    if (exit.state.oomKilled) {
      this.sendFailed(
        assignment,
        "CONTAINER_OUT_OF_MEMORY",
        "Execution exceeded its memory limit",
        true,
      );
      return;
    }
    if (exit.result) {
      if (exit.result.status === "completed") {
        this.sendCompleted(assignment);
      } else if (exit.result.status === "cancelled") {
        this.sendCancelled(assignment, exit.result.terminalReason ?? "execution cancelled");
      } else {
        this.sendFailed(
          assignment,
          harnessFailureCode(exit.result.error?.code),
          failureReason(exit.result.error?.message ?? "Harness execution failed"),
          exit.result.error?.retryable ?? true,
        );
      }
      return;
    }
    if (exit.state.exitCode === 0) {
      this.sendCompleted(assignment);
      return;
    }
    if (exit.state.exitCode === null) {
      this.sendFailed(
        assignment,
        "CONTAINER_EXITED",
        failureReason(exit.state.error ?? "Container exited without an exit code"),
        true,
      );
      return;
    }
    this.sendFailed(
      assignment,
      "CONTAINER_EXIT_NONZERO",
      `Execution container exited with code ${exit.state.exitCode}`,
      true,
    );
  }

  private async handleError(
    payload: Extract<WorkerServerMessage, { type: "worker.error" }>["payload"],
  ): Promise<void> {
    this.logger.warn(
      { code: payload.code, message: payload.message },
      "Control plane rejected a worker message",
    );
    if (payload.code === "NO_JOB_AVAILABLE") {
      if (payload.jobId) {
        this.clearPendingClaim(payload.jobId);
      } else {
        this.clearPendingClaims();
      }
      return;
    }
    if (payload.jobId && isLeaseLossCode(payload.code)) {
      const delivery = this.executionEventDeliveries.get(payload.jobId);
      if (delivery && (!payload.leaseId || delivery.leaseId === payload.leaseId)) {
        this.clearExecutionEventDelivery(payload.jobId);
      }
      const active = this.active.get(payload.jobId);
      if (active && (!payload.leaseId || active.assignment.leaseId === payload.leaseId)) {
        try {
          await this.containers.stop(payload.jobId, "orphan", this.workerId ?? "", {
            emit: false,
          });
        } catch (error) {
          this.logger.error(
            { err: error, jobId: payload.jobId },
            "Failed to stop container after lease loss",
          );
          return;
        }
        this.active.delete(payload.jobId);
        this.drainDeferredAvailable();
      }
    }
  }

  private async handleClose(info: TransportCloseInfo): Promise<void> {
    this.registered = false;
    for (const delivery of this.executionEventDeliveries.values()) {
      delivery.sent.clear();
    }
    this.clearHeartbeat();
    this.clearReconciliation();
    this.clearPendingClaims();
    this.deferredAvailable.clear();
    if (info.willReconnect) {
      this.logger.warn(
        { code: info.code, reason: info.reason },
        "Waiting to reconnect to the control plane",
      );
      return;
    }
    await this.terminate();
  }

  private async terminate(): Promise<void> {
    if (this.terminating) {
      return;
    }
    this.terminating = true;
    this.clearTimers();
    this.clearPendingClaims();
    this.deferredAvailable.clear();
    const workerId = this.workerId;
    for (const jobId of this.active.keys()) {
      try {
        await this.containers.stop(jobId, "shutdown", workerId ?? "", {
          emit: false,
        });
      } catch (error) {
        this.logger.error({ err: error, jobId }, "Failed to stop container during termination");
      }
    }
    this.active.clear();
    this.executionEventDeliveries.clear();
    await this.containers.close();
    if (workerId) {
      try {
        await this.containers.cleanupOrphans(new Set(), workerId);
      } catch (error) {
        this.logger.error({ err: error }, "Failed to reconcile containers during termination");
      }
    }
    this.resolveStopped?.();
  }

  private armHeartbeat(intervalSeconds: number): void {
    this.clearHeartbeat();
    const timer = setInterval(
      () => {
        void this.sendHeartbeat();
      },
      Math.max(1_000, intervalSeconds * 1_000),
    );
    timer.unref();
    this.heartbeatTimer = timer;
  }

  private async sendHeartbeat(): Promise<void> {
    if (!this.registered || this.shutDown) {
      return;
    }
    await this.refreshRuntime();
    this.transport.send(
      workerMessage(WORKER_MESSAGE_TYPES.heartbeat, {
        status: this.runtimeHealthy ? "healthy" : "degraded",
        activeExecutions: this.active.size,
        capabilities: this.capabilities(),
      }),
    );
  }

  private capabilities(): WorkerCapabilities {
    const capabilities: WorkerCapabilities = {
      runtime: this.config.runtimeName,
      maxConcurrentExecutions: this.config.maxConcurrentExecutions,
      credentialInjection: this.config.credentialInjection,
      labels: { ...this.config.labels },
    };
    if (this.runtimeInfo) {
      capabilities.runtimeVersion = this.runtimeInfo.version;
      capabilities.os = this.runtimeInfo.os;
      capabilities.architecture = this.runtimeInfo.architecture;
      capabilities.cpuCount = this.runtimeInfo.cpuCount;
      capabilities.memoryBytes = this.runtimeInfo.memoryBytes;
    }
    return capabilities;
  }

  private armLeaseRenewal(): void {
    this.clearLeaseRenewal();
    const timer = setInterval(() => {
      void this.renewLeases();
    }, this.config.leaseRenewIntervalMs);
    timer.unref();
    this.leaseTimer = timer;
  }

  private async renewLeases(): Promise<void> {
    if (this.shutDown) {
      return;
    }
    const now = Date.now();
    for (const [jobId, active] of this.active) {
      const expiresAt = Date.parse(active.assignment.leaseExpiresAt);
      if (Number.isFinite(expiresAt) && now > expiresAt + 1_000) {
        this.logger.error(
          { jobId, executionId: active.assignment.executionId },
          "Job lease expired; stopping the local container",
        );
        try {
          await this.containers.stop(jobId, "orphan", this.workerId ?? "", {
            emit: false,
          });
        } catch (error) {
          this.logger.error({ err: error, jobId }, "Failed to stop container after lease expiry");
          continue;
        }
        this.active.delete(jobId);
      }
      if (!this.registered) {
        continue;
      }
      this.transport.send(
        workerMessage(WORKER_MESSAGE_TYPES.jobRenew, {
          jobId,
          leaseId: active.assignment.leaseId,
        }),
      );
    }
  }

  private scheduleReconciliation(): void {
    this.clearReconciliation();
    const timer = setTimeout(() => {
      this.reconcileTimer = undefined;
      void this.reconcileContainers();
    }, this.config.reconcileDelayMs);
    timer.unref();
    this.reconcileTimer = timer;
  }

  private async reconcileContainers(): Promise<void> {
    if (!this.registered || !this.workerId) {
      return;
    }
    try {
      const removed = await this.containers.cleanupOrphans(
        new Set(this.active.keys()),
        this.workerId,
      );
      if (removed > 0) {
        this.logger.info({ removed }, "Reconciled orphaned execution containers");
      }
    } catch (error) {
      this.logger.error({ err: error }, "Container reconciliation failed");
    }
  }

  private sendAccepted(assignment: WorkerJobAssignment): void {
    this.transport.send(
      workerMessage(WORKER_MESSAGE_TYPES.jobAccepted, {
        jobId: assignment.jobId,
        leaseId: assignment.leaseId,
      }),
    );
  }

  private sendRunning(assignment: WorkerJobAssignment): void {
    this.transport.send(
      workerMessage(WORKER_MESSAGE_TYPES.jobRunning, {
        jobId: assignment.jobId,
        leaseId: assignment.leaseId,
      }),
    );
  }

  private sendCompleted(assignment: WorkerJobAssignment): void {
    this.transport.send(
      workerMessage(WORKER_MESSAGE_TYPES.jobCompleted, {
        jobId: assignment.jobId,
        leaseId: assignment.leaseId,
      }),
    );
  }

  private sendCancelled(assignment: WorkerJobAssignment, reason: string | null | undefined): void {
    this.transport.send(
      workerMessage(WORKER_MESSAGE_TYPES.jobCancelled, {
        jobId: assignment.jobId,
        leaseId: assignment.leaseId,
        reason: failureReason(reason ?? undefined),
      }),
    );
  }

  private sendFailed(
    assignment: WorkerJobAssignment,
    code: string,
    reason: string | undefined,
    retryable: boolean,
  ): void {
    this.transport.send(
      workerMessage(WORKER_MESSAGE_TYPES.jobFailed, {
        jobId: assignment.jobId,
        leaseId: assignment.leaseId,
        failureCode: code,
        reason: failureReason(reason),
        retryable,
      }),
    );
  }

  private clearPendingClaim(jobId: string): void {
    const timer = this.pendingClaims.get(jobId);
    if (timer) {
      clearTimeout(timer);
      this.pendingClaims.delete(jobId);
    }
  }

  private clearPendingClaims(): void {
    for (const timer of this.pendingClaims.values()) {
      clearTimeout(timer);
    }
    this.pendingClaims.clear();
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private clearLeaseRenewal(): void {
    if (this.leaseTimer) {
      clearInterval(this.leaseTimer);
      this.leaseTimer = undefined;
    }
  }

  private clearReconciliation(): void {
    if (this.reconcileTimer) {
      clearTimeout(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
  }

  private clearTimers(): void {
    this.clearHeartbeat();
    this.clearLeaseRenewal();
    this.clearReconciliation();
  }
}
