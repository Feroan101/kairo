import type {
  HarnessEventEnvelope,
  HarnessExecutionResult,
  WorkerJobAssignment,
} from "@kairo/contracts";
import type { WorkerConfig } from "./config.ts";
import {
  appendHarnessCommand,
  CONTROL_CONTAINER_DIRECTORY,
  harnessCommand,
  harnessEnvironments,
  harnessFiles,
  prepareHarnessExecution,
  readHarnessEvents,
  readHarnessResult,
} from "./harness.ts";
import { errorMessage, RuntimeError } from "./runtime/errors.ts";
import type {
  ContainerSpec,
  RuntimeBackend,
  RuntimeContainerLogs,
  RuntimeContainerState,
} from "./runtime/types.ts";
import { validateManagedContainer } from "./runtime/validation.ts";
import type { WorkspaceManager } from "./workspace.ts";

export interface ContainerLogger {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
  error(payload: Record<string, unknown>, message: string): void;
}

export type ContainerStopReason = "cancelled" | "timeout" | "shutdown" | "orphan";

export interface ContainerExit {
  jobId: string;
  state: RuntimeContainerState;
  logs: RuntimeContainerLogs;
  reason: ContainerStopReason | "exited";
  timedOut: boolean;
  result?: HarnessExecutionResult | undefined;
}

export type EnsureContainerResult =
  | {
      kind: "running";
      state: RuntimeContainerState;
      workspacePath: string;
      adopted: boolean;
    }
  | {
      kind: "exited";
      exit: ContainerExit;
      adopted: boolean;
    };

interface ManagedEntry {
  jobId: string;
  organizationId: string;
  executionId: string;
  agentId: string;
  workerId: string;
  attempt: number;
  containerId: string;
  workspacePath: string;
  startedAtMs: number;
  deadlineTimer: NodeJS.Timeout;
  stopping: boolean;
  eventOffset: number;
  scanOffset: number;
  pendingEvents: Map<string, { endOffset: number; acknowledged: boolean }>;
  finishing?: Promise<ContainerExit>;
}

export interface ContainerManagerOptions {
  backend: RuntimeBackend;
  workspace: WorkspaceManager;
  config: Pick<
    WorkerConfig,
    | "cpuCores"
    | "memoryBytes"
    | "pidsLimit"
    | "timeoutMs"
    | "stopGraceMs"
    | "pollIntervalMs"
    | "outputTailBytes"
    | "runtimeImage"
    | "allowedRuntimeImages"
    | "containerCommand"
    | "containerEnvironment"
    | "containerUser"
    | "network"
    | "credentialInjection"
  >;
  logger: ContainerLogger;
  onExit?: (exit: ContainerExit) => void;
  onEvent?: (jobId: string, event: HarnessEventEnvelope) => void;
}

const MANAGED_LABEL = "kairo.managed";
const WORKSPACE_DESTINATION = "/workspace";
const MAX_TMPFS_BYTES = 67_108_864;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    timer.unref();
  });
}

function startedAtMilliseconds(state: RuntimeContainerState, now: number): number {
  if (!state.startedAt) {
    return now;
  }
  const value = Date.parse(state.startedAt);
  return Number.isFinite(value) ? value : now;
}

export class ContainerManager {
  private readonly backend: RuntimeBackend;
  private readonly workspace: WorkspaceManager;
  private readonly config: ContainerManagerOptions["config"];
  private readonly logger: ContainerLogger;
  private readonly onExit: ((exit: ContainerExit) => void) | undefined;
  private readonly onEvent: ((jobId: string, event: HarnessEventEnvelope) => void) | undefined;
  private readonly entries = new Map<string, ManagedEntry>();
  private readonly pending = new Set<string>();
  private closed = false;

  constructor(options: ContainerManagerOptions) {
    this.backend = options.backend;
    this.workspace = options.workspace;
    this.config = options.config;
    this.logger = options.logger;
    this.onExit = options.onExit;
    this.onEvent = options.onEvent;
  }

  async ensure(
    assignment: WorkerJobAssignment,
    workerId: string,
    options: { allowCreate: boolean },
  ): Promise<EnsureContainerResult> {
    if (this.closed) {
      throw new RuntimeError("RUNTIME_UNAVAILABLE", "Container manager is shutting down");
    }

    const current = this.entries.get(assignment.jobId);
    if (current) {
      const state = await this.inspectCurrentEntry(current);
      if (state) {
        if (state.running || state.status === "created") {
          return {
            kind: "running",
            state,
            workspacePath: current.workspacePath,
            adopted: true,
          };
        }
        current.stopping = true;
        this.entries.delete(assignment.jobId);
        clearTimeout(current.deadlineTimer);
        const exit = await this.finish(current, state, "exited", false);
        return { kind: "exited", exit, adopted: true };
      }
    }

    this.pending.add(assignment.jobId);
    try {
      const existing = await this.findByJob(assignment.jobId, workerId);
      if (existing) {
        const state = await this.inspectOrThrow(existing.id);
        validateManagedContainer(state, assignment.jobId);
        if (state.labels["kairo.attempt"] !== String(assignment.attempt)) {
          const staleWorkspace = await this.workspacePathFromState(state);
          await this.forceRemove(state.id);
          await this.workspace.cleanup(staleWorkspace);
          if (!options.allowCreate) {
            throw new RuntimeError(
              "CONTAINER_LOST",
              "Container belongs to a different execution attempt",
            );
          }
        } else {
          const workspacePath = await this.workspacePathFromState(state);
          if (state.status === "exited" || state.status === "dead") {
            const entry = this.entry(
              assignment,
              workerId,
              state.id,
              workspacePath,
              startedAtMilliseconds(state, Date.now()),
            );
            entry.stopping = true;
            const exit = await this.finish(entry, state, "exited", false);
            return { kind: "exited", exit, adopted: true };
          }
          let runningState = state;
          if (state.status === "created") {
            await this.backend.start(state.id);
            runningState = await this.inspectOrThrow(state.id);
          }
          if (runningState.status !== "running") {
            throw new RuntimeError(
              "CONTAINER_OPERATION_FAILED",
              `Container cannot be adopted in state ${runningState.status}`,
            );
          }
          const entry = this.entry(
            assignment,
            workerId,
            state.id,
            workspacePath,
            startedAtMilliseconds(runningState, Date.now()),
          );
          this.entries.set(assignment.jobId, entry);
          this.scheduleDeadline(entry);
          void this.monitor(entry);
          this.logContainer(entry, state.id, "container.adopted");
          return {
            kind: "running",
            state: runningState,
            workspacePath,
            adopted: true,
          };
        }
      }

      if (!options.allowCreate) {
        throw new RuntimeError(
          "CONTAINER_LOST",
          "No managed container exists for an already-running job",
        );
      }

      const workspacePath = await this.workspace.create(assignment.jobId, assignment.attempt);
      let state: RuntimeContainerState;
      let createdContainerId: string | undefined;
      try {
        await prepareHarnessExecution({
          workspacePath,
          assignment,
          containerUser: this.config.containerUser,
        });
        const spec = this.buildSpec(assignment, workerId, workspacePath);
        state = await this.backend.create(spec);
        createdContainerId = state.id;
        await this.backend.start(state.id);
        state = await this.inspectOrThrow(state.id);
      } catch (error) {
        if (createdContainerId) {
          await this.forceRemove(createdContainerId);
        }
        await this.cleanupFailedLaunch(workspacePath);
        throw error;
      }

      const entry = this.entry(
        assignment,
        workerId,
        state.id,
        workspacePath,
        startedAtMilliseconds(state, Date.now()),
      );
      this.entries.set(assignment.jobId, entry);
      this.scheduleDeadline(entry);
      void this.monitor(entry);
      this.logContainer(entry, state.id, "container.started");
      return { kind: "running", state, workspacePath, adopted: false };
    } finally {
      this.pending.delete(assignment.jobId);
    }
  }

  async stop(
    jobId: string,
    reason: ContainerStopReason,
    workerId: string,
    options: { emit: boolean },
  ): Promise<ContainerExit | undefined> {
    const current = this.entries.get(jobId);
    if (current) {
      current.stopping = true;
      clearTimeout(current.deadlineTimer);
      const state = await this.safeInspect(current.containerId);
      return this.finish(current, state, reason, options.emit);
    }

    const existing = await this.findByJob(jobId, workerId);
    if (!existing) {
      return undefined;
    }
    const state = await this.inspectOrThrow(existing.id);
    validateManagedContainer(state, jobId);
    const workspacePath = await this.workspacePathFromState(state);
    const entry = {
      jobId,
      organizationId: state.labels["kairo.organizationId"] ?? "unknown",
      executionId: state.labels["kairo.executionId"] ?? "unknown",
      agentId: state.labels["kairo.agentId"] ?? "unknown",
      workerId,
      attempt: Number(state.labels["kairo.attempt"] ?? "0"),
      containerId: state.id,
      workspacePath,
      startedAtMs: startedAtMilliseconds(state, Date.now()),
      deadlineTimer: setTimeout(() => undefined, 1),
      stopping: true,
      eventOffset: 0,
      scanOffset: 0,
      pendingEvents: new Map(),
    } satisfies ManagedEntry;
    clearTimeout(entry.deadlineTimer);
    return this.finish(entry, state, reason, options.emit);
  }

  async cleanupOrphans(activeJobIds: ReadonlySet<string>, workerId: string): Promise<number> {
    const containers = await this.backend.list({
      [MANAGED_LABEL]: "true",
      "kairo.workerId": workerId,
    });
    const activePaths = new Set<string>();
    let removed = 0;

    for (const container of containers) {
      const jobId = container.labels["kairo.jobId"];
      if (!jobId) {
        continue;
      }
      if (this.pending.has(jobId)) {
        continue;
      }
      if (activeJobIds.has(jobId)) {
        const entry = this.entries.get(jobId);
        if (entry) {
          activePaths.add(entry.workspacePath);
        } else {
          try {
            const state = await this.inspectOrThrow(container.id);
            activePaths.add(await this.workspacePathFromState(state));
          } catch (error) {
            this.logger.warn(
              { err: error, jobId, containerId: container.id },
              "Failed to inspect active container during reconciliation",
            );
          }
        }
        continue;
      }

      this.logger.warn(
        { jobId, containerId: container.id },
        "Removing container that is no longer assigned to this worker",
      );
      try {
        const state = await this.inspectOrThrow(container.id);
        validateManagedContainer(state, jobId);
        const workspacePath = await this.workspacePathFromState(state);
        const entry = {
          jobId,
          organizationId: state.labels["kairo.organizationId"] ?? "unknown",
          executionId: state.labels["kairo.executionId"] ?? "unknown",
          agentId: state.labels["kairo.agentId"] ?? "unknown",
          workerId,
          attempt: Number(state.labels["kairo.attempt"] ?? "0"),
          containerId: state.id,
          workspacePath,
          startedAtMs: startedAtMilliseconds(state, Date.now()),
          deadlineTimer: setTimeout(() => undefined, 1),
          stopping: true,
          eventOffset: 0,
          scanOffset: 0,
          pendingEvents: new Map(),
        } satisfies ManagedEntry;
        clearTimeout(entry.deadlineTimer);
        await this.finish(entry, state, "orphan", false);
        removed += 1;
      } catch (error) {
        this.logger.error(
          { err: error, jobId, containerId: container.id },
          "Failed to remove orphaned container",
        );
      }
    }

    const workspacesRemoved = await this.workspace.cleanupOrphans(activePaths);
    return removed + workspacesRemoved;
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const entries = [...this.entries.values()];
    await Promise.allSettled(
      entries.map(async (entry) => {
        entry.stopping = true;
        clearTimeout(entry.deadlineTimer);
        const state = await this.safeInspect(entry.containerId);
        await this.finish(entry, state, "shutdown", false);
      }),
    );
  }

  private buildSpec(
    assignment: WorkerJobAssignment,
    workerId: string,
    workspacePath: string,
  ): ContainerSpec {
    const tmpfsBytes = Math.min(
      MAX_TMPFS_BYTES,
      Math.max(1_048_576, Math.floor(this.config.memoryBytes / 8)),
    );
    if (!this.config.allowedRuntimeImages.includes(this.config.runtimeImage)) {
      throw new RuntimeError(
        "INVALID_CONTAINER_SPEC",
        "Runtime image is not allowed by worker configuration",
      );
    }
    const providerCredentials =
      assignment.providerCredentials && assignment.providerCredentials.length > 0
        ? assignment.providerCredentials
        : assignment.providerCredential
          ? [assignment.providerCredential]
          : [];
    const providerEnvironment = harnessEnvironments(
      providerCredentials,
      this.config.credentialInjection,
    );
    const environment: Record<string, string> = { ...this.config.containerEnvironment };
    for (const [key, value] of Object.entries(providerEnvironment)) {
      environment[key] = value;
    }
    const files = harnessFiles(workspacePath);
    return {
      jobId: assignment.jobId,
      organizationId: assignment.organizationId,
      executionId: assignment.executionId,
      agentId: assignment.agentId,
      workerId,
      image: this.config.runtimeImage,
      command: harnessCommand(this.config.containerCommand, files, assignment),
      environment,
      user: `${this.config.containerUser.uid}:${this.config.containerUser.gid}`,
      workspace: {
        hostPath: workspacePath,
        containerPath: WORKSPACE_DESTINATION,
        readOnly: false,
      },
      controlChannel: {
        hostPath: files.hostControlDirectory,
        containerPath: CONTROL_CONTAINER_DIRECTORY,
      },
      resources: {
        cpuCores: this.config.cpuCores,
        memoryBytes: this.config.memoryBytes,
        pidsLimit: this.config.pidsLimit,
        tmpfsBytes,
        timeoutMs: this.config.timeoutMs,
      },
      network: this.config.network,
      labels: {
        [MANAGED_LABEL]: "true",
        "kairo.schemaVersion": "1.0.0",
        "kairo.jobId": assignment.jobId,
        "kairo.executionId": assignment.executionId,
        "kairo.organizationId": assignment.organizationId,
        "kairo.agentId": assignment.agentId,
        "kairo.workerId": workerId,
        "kairo.attempt": String(assignment.attempt),
      },
    };
  }

  private entry(
    assignment: WorkerJobAssignment,
    workerId: string,
    containerId: string,
    workspacePath: string,
    startedAtMs: number,
  ): ManagedEntry {
    return {
      jobId: assignment.jobId,
      organizationId: assignment.organizationId,
      executionId: assignment.executionId,
      agentId: assignment.agentId,
      workerId,
      attempt: assignment.attempt,
      containerId,
      workspacePath,
      startedAtMs,
      deadlineTimer: setTimeout(() => undefined, 1),
      stopping: false,
      eventOffset: 0,
      scanOffset: 0,
      pendingEvents: new Map(),
    };
  }

  private scheduleDeadline(entry: ManagedEntry): void {
    clearTimeout(entry.deadlineTimer);
    const deadline = entry.startedAtMs + this.config.timeoutMs;
    const delayMs = Math.max(1, deadline - Date.now());
    const timer = setTimeout(() => {
      void this.expire(entry);
    }, delayMs);
    timer.unref();
    entry.deadlineTimer = timer;
  }

  private async expire(entry: ManagedEntry): Promise<void> {
    if (this.entries.get(entry.jobId) !== entry || entry.stopping) {
      return;
    }
    entry.stopping = true;
    this.logContainer(entry, entry.containerId, "container.timed_out");
    const state = await this.safeInspect(entry.containerId);
    await this.finish(entry, state, "timeout", true);
  }

  private async monitor(entry: ManagedEntry): Promise<void> {
    while (!this.closed && this.entries.get(entry.jobId) === entry && !entry.stopping) {
      await delay(this.config.pollIntervalMs);
      if (this.entries.get(entry.jobId) !== entry || entry.stopping) {
        return;
      }
      await this.drainEvents(entry);
      if (this.entries.get(entry.jobId) !== entry || entry.stopping) {
        return;
      }
      let state: RuntimeContainerState;
      try {
        state = await this.backend.inspect(entry.containerId);
      } catch (error) {
        this.entries.delete(entry.jobId);
        clearTimeout(entry.deadlineTimer);
        const state = {
          id: entry.containerId,
          name: "",
          image: this.config.runtimeImage,
          status: "unknown" as const,
          running: false,
          exitCode: null,
          oomKilled: false,
          error: errorMessage(error),
          createdAt: null,
          startedAt: null,
          finishedAt: null,
          labels: {},
          mounts: [],
        };
        const exit = await this.finish(entry, state, "exited", true);
        void exit;
        return;
      }
      if (state.running || state.status === "created") {
        continue;
      }
      entry.stopping = true;
      clearTimeout(entry.deadlineTimer);
      await this.finish(entry, state, "exited", true);
      return;
    }
  }

  private async finish(
    entry: ManagedEntry,
    state: RuntimeContainerState,
    reason: ContainerStopReason | "exited",
    emit: boolean,
  ): Promise<ContainerExit> {
    if (entry.finishing) {
      return entry.finishing;
    }
    const finishing = this.performFinish(entry, state, reason, emit);
    entry.finishing = finishing;
    return finishing;
  }

  private async performFinish(
    entry: ManagedEntry,
    state: RuntimeContainerState,
    reason: ContainerStopReason | "exited",
    emit: boolean,
  ): Promise<ContainerExit> {
    clearTimeout(entry.deadlineTimer);
    let finalState = state;
    let stopped = true;

    if (reason !== "exited" && state.running) {
      try {
        await this.backend.stop(entry.containerId, { gracePeriodMs: this.config.stopGraceMs });
      } catch (error) {
        this.logger.warn(
          { err: error, jobId: entry.jobId, containerId: entry.containerId },
          "Graceful container stop failed; forcing removal",
        );
        try {
          await this.backend.remove(entry.containerId);
          stopped = true;
        } catch (removeError) {
          stopped = false;
          this.logger.error(
            { err: removeError, jobId: entry.jobId, containerId: entry.containerId },
            "Container removal failed after stop failure",
          );
        }
      }
      const inspected = await this.safeInspect(entry.containerId);
      if (inspected) {
        finalState = inspected;
      }
    }

    await this.drainEvents(entry);
    const result = await this.safeHarnessResult(entry);
    const logs = await this.safeLogs(entry.containerId);
    if (stopped) {
      try {
        await this.backend.remove(entry.containerId);
        await this.workspace.cleanup(entry.workspacePath);
      } catch (error) {
        this.logger.error(
          { err: error, jobId: entry.jobId, containerId: entry.containerId },
          "Container cleanup failed",
        );
      }
    }

    if (this.entries.get(entry.jobId) === entry) {
      this.entries.delete(entry.jobId);
    }
    const exit: ContainerExit = {
      jobId: entry.jobId,
      state: finalState,
      logs,
      reason,
      timedOut: reason === "timeout",
      result,
    };
    this.logContainer(entry, entry.containerId, "container.exited", {
      exitCode: finalState.exitCode,
      oomKilled: finalState.oomKilled,
      reason,
      outputBytes: logs.bytes,
      outputTruncated: logs.truncated,
    });
    if (emit) {
      this.onExit?.(exit);
    }
    return exit;
  }

  async interruptGeneration(
    jobId: string,
    command: {
      commandId: string;
      requestedAt: string;
      reason: string | null;
    },
  ): Promise<boolean> {
    const entry = this.entries.get(jobId);
    const workspacePath = entry?.workspacePath;
    if (!workspacePath) {
      return false;
    }
    const files = harnessFiles(workspacePath);
    await appendHarnessCommand(files.hostCommands, {
      schemaVersion: "1.0.0",
      commandId: command.commandId,
      type: "generation.interrupt",
      jobId,
      executionId: entry.executionId,
      requestedAt: command.requestedAt,
      reason: command.reason,
    });
    this.logger.info(
      {
        event: "container.generation_interrupt_requested",
        jobId,
        executionId: entry.executionId,
        organizationId: entry.organizationId,
        agentId: entry.agentId,
        workerId: entry.workerId,
        containerId: entry.containerId,
      },
      "container.generation_interrupt_requested",
    );
    return true;
  }

  acknowledgeEvent(jobId: string, eventId: string): void {
    const entry = this.entries.get(jobId);
    if (!entry) {
      return;
    }
    const pending = entry.pendingEvents.get(eventId);
    if (!pending) {
      return;
    }
    pending.acknowledged = true;
    for (const [pendingId, record] of entry.pendingEvents) {
      if (!record.acknowledged) {
        break;
      }
      entry.pendingEvents.delete(pendingId);
      entry.eventOffset = record.endOffset;
    }
  }

  private async drainEvents(entry: ManagedEntry): Promise<void> {
    try {
      const files = harnessFiles(entry.workspacePath);
      const batch = await readHarnessEvents(files.hostEvents, entry.scanOffset);
      entry.scanOffset = batch.offset;
      if (batch.invalid > 0) {
        this.logger.warn(
          { jobId: entry.jobId, invalid: batch.invalid },
          "Skipped malformed harness execution events",
        );
      }
      for (const record of batch.events) {
        const eventId = record.event.eventId;
        if (entry.pendingEvents.has(eventId)) {
          continue;
        }
        entry.pendingEvents.set(eventId, {
          endOffset: record.endOffset,
          acknowledged: false,
        });
        this.onEvent?.(entry.jobId, record.event);
      }
    } catch (error) {
      this.logger.warn(
        { err: error, jobId: entry.jobId },
        "Failed to read harness execution events",
      );
    }
  }

  private async safeHarnessResult(
    entry: ManagedEntry,
  ): Promise<HarnessExecutionResult | undefined> {
    try {
      return await readHarnessResult(harnessFiles(entry.workspacePath).hostResult);
    } catch (error) {
      this.logger.warn(
        { err: error, jobId: entry.jobId },
        "Failed to read the harness execution result",
      );
      return undefined;
    }
  }

  private async findByJob(
    jobId: string,
    workerId: string,
  ): Promise<RuntimeContainerState | undefined> {
    const containers = await this.backend.list({
      [MANAGED_LABEL]: "true",
      "kairo.jobId": jobId,
      "kairo.workerId": workerId,
    });
    if (containers.length === 0) {
      return undefined;
    }
    if (containers.length > 1) {
      this.logger.warn(
        { jobId, count: containers.length },
        "Multiple containers found for one job; using the first",
      );
    }
    return containers[0];
  }

  private async inspectOrThrow(containerId: string): Promise<RuntimeContainerState> {
    try {
      return await this.backend.inspect(containerId);
    } catch (error) {
      throw error instanceof RuntimeError
        ? error
        : new RuntimeError("CONTAINER_OPERATION_FAILED", "Container inspection failed", {
            cause: error,
          });
    }
  }

  private async inspectCurrentEntry(
    entry: ManagedEntry,
  ): Promise<RuntimeContainerState | undefined> {
    try {
      return await this.inspectOrThrow(entry.containerId);
    } catch (error) {
      if (!(error instanceof RuntimeError) || error.code !== "CONTAINER_NOT_FOUND") {
        throw error;
      }
      entry.stopping = true;
      this.entries.delete(entry.jobId);
      clearTimeout(entry.deadlineTimer);
      try {
        await this.workspace.cleanup(entry.workspacePath);
      } catch (cleanupError) {
        this.logger.warn(
          { err: cleanupError, jobId: entry.jobId, workspacePath: entry.workspacePath },
          "Failed to clean up workspace for a missing container",
        );
      }
      return undefined;
    }
  }

  private async safeInspect(containerId: string): Promise<RuntimeContainerState> {
    try {
      return await this.backend.inspect(containerId);
    } catch {
      return {
        id: containerId,
        name: "",
        image: this.config.runtimeImage,
        status: "unknown",
        running: false,
        exitCode: null,
        oomKilled: false,
        error: null,
        createdAt: null,
        startedAt: null,
        finishedAt: null,
        labels: {},
        mounts: [],
      };
    }
  }

  private async safeLogs(containerId: string): Promise<RuntimeContainerLogs> {
    try {
      return await this.backend.logs(containerId, {
        tailLines: 500,
        maxBytes: this.config.outputTailBytes,
      });
    } catch (error) {
      this.logger.warn({ err: error, containerId }, "Container output could not be captured");
      return { stdout: "", stderr: "", truncated: false, bytes: 0 };
    }
  }

  private async workspacePathFromState(state: RuntimeContainerState): Promise<string> {
    const mount = state.mounts.find((candidate) => candidate.destination === WORKSPACE_DESTINATION);
    if (!mount) {
      await this.forceRemove(state.id);
      throw new RuntimeError("CONTAINER_LOST", "Container has no managed workspace mount");
    }
    try {
      return await this.workspace.assertManagedPath(mount.source);
    } catch (error) {
      await this.forceRemove(state.id);
      throw error;
    }
  }

  private async cleanupFailedLaunch(workspacePath: string): Promise<void> {
    try {
      await this.workspace.cleanup(workspacePath);
    } catch (error) {
      this.logger.warn(
        { err: error, workspacePath },
        "Failed to clean up workspace after launch error",
      );
    }
  }

  private async forceRemove(containerId: string): Promise<void> {
    try {
      await this.backend.stop(containerId, { gracePeriodMs: 1_000 });
    } catch (error) {
      void error;
    }
    try {
      await this.backend.remove(containerId);
    } catch (error) {
      this.logger.error({ err: error, containerId }, "Forced container removal failed");
    }
  }

  private logContainer(
    entry: ManagedEntry,
    containerId: string,
    message: string,
    extra: Record<string, unknown> = {},
  ): void {
    this.logger.info(
      {
        event: message,
        jobId: entry.jobId,
        executionId: entry.executionId,
        organizationId: entry.organizationId,
        agentId: entry.agentId,
        workerId: entry.workerId,
        containerId,
        ...extra,
      },
      message,
    );
  }
}
