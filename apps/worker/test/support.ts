import {
  WORKER_SCHEMA_VERSION,
  type WorkerInboundMessage,
  type WorkerJobAssignment,
  type WorkerServerMessage,
} from "@kairo/contracts";
import { RuntimeError } from "../src/runtime/errors.ts";
import type {
  ContainerExecOptions,
  ContainerExecResult,
  ContainerSpec,
  RuntimeBackend,
  RuntimeContainerLogs,
  RuntimeContainerState,
  RuntimeInfo,
} from "../src/runtime/types.ts";
import type { ControlPlaneTransport, TransportCloseInfo } from "../src/transport.ts";

export const IDS = {
  job: "11111111-1111-4111-8111-111111111111",
  execution: "22222222-2222-4222-8222-222222222222",
  organization: "33333333-3333-4333-8333-333333333333",
  agent: "44444444-4444-4444-8444-444444444444",
  lease: "55555555-5555-4555-8555-555555555555",
  worker: "66666666-6666-4666-8666-666666666666",
  connection: "77777777-7777-4777-8777-777777777777",
  message: "88888888-8888-4888-8888-888888888888",
  otherJob: "99999999-9999-4999-8999-999999999999",
} as const;

export const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export function nowIso(): string {
  return new Date().toISOString();
}

export function assignment(overrides: Partial<WorkerJobAssignment> = {}): WorkerJobAssignment {
  return {
    jobId: IDS.job,
    organizationId: IDS.organization,
    executionId: IDS.execution,
    agentId: IDS.agent,
    task: "test task",
    correlationId: null,
    status: "claimed",
    leaseId: IDS.lease,
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    attempt: 1,
    maxAttempts: 3,
    requiredCapabilities: {},
    cancellationRequestedAt: null,
    cancellationReason: null,
    generationInterruptRequestedAt: null,
    generationInterruptReason: null,
    execution: {
      systemInstructions: null,
      model: {
        provider: "openai",
        model: "gpt-test",
        timeoutSeconds: 30,
        streamResponses: false,
      },
      grantedPermissions: [],
      policy: {
        maxIterations: 8,
        maxModelRequests: 8,
        maxToolCalls: 0,
        timeoutSeconds: 120,
      },
    },
    providerCredential: null,
    ...overrides,
  };
}

export function message<T extends WorkerServerMessage["type"]>(
  type: T,
  payload: Extract<WorkerServerMessage, { type: T }>["payload"],
): Extract<WorkerServerMessage, { type: T }> {
  return {
    messageId: IDS.message,
    type,
    schemaVersion: WORKER_SCHEMA_VERSION,
    createdAt: nowIso(),
    payload,
  } as Extract<WorkerServerMessage, { type: T }>;
}

export function registeredMessage(): Extract<WorkerServerMessage, { type: "worker.registered" }> {
  return message("worker.registered", {
    connectionId: IDS.connection,
    workerId: IDS.worker,
    organizationId: IDS.organization,
    heartbeatIntervalSeconds: 30,
    heartbeatTimeoutSeconds: 45,
    serverTime: nowIso(),
  });
}

export class FakeRuntime implements RuntimeBackend {
  readonly containers = new Map<string, RuntimeContainerState>();
  readonly createCalls: ContainerSpec[] = [];
  readonly startCalls: string[] = [];
  readonly stopCalls: string[] = [];
  readonly removeCalls: string[] = [];
  readonly execCalls: Array<{ containerId: string; options: ContainerExecOptions }> = [];
  execResult: ContainerExecResult = {
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    truncated: false,
  };
  execHandler?: (
    containerId: string,
    options: ContainerExecOptions,
  ) => Promise<ContainerExecResult> | ContainerExecResult;
  logsValue: RuntimeContainerLogs = {
    stdout: "",
    stderr: "",
    truncated: false,
    bytes: 0,
  };
  infoError: Error | undefined;
  startError: Error | undefined;
  startGate: Promise<void> | undefined;
  private nextId = 1;

  async info(): Promise<RuntimeInfo> {
    if (this.infoError) {
      throw this.infoError;
    }
    return {
      runtime: "docker",
      version: "27.0.0",
      os: "linux",
      architecture: "x64",
      cpuCount: 8,
      memoryBytes: 8_589_934_592,
    };
  }

  async create(spec: ContainerSpec): Promise<RuntimeContainerState> {
    this.createCalls.push(spec);
    const id = `container-${this.nextId++}`;
    const state: RuntimeContainerState = {
      id,
      name: `kairo-job-${spec.jobId}`,
      image: spec.image,
      status: "created",
      running: false,
      exitCode: null,
      oomKilled: false,
      error: null,
      createdAt: nowIso(),
      startedAt: null,
      finishedAt: null,
      labels: { ...spec.labels },
      mounts: [
        {
          type: "bind",
          source: spec.workspace.hostPath,
          destination: spec.workspace.containerPath,
          readOnly: false,
        },
      ],
    };
    this.containers.set(id, state);
    return structuredClone(state);
  }

  async start(containerId: string): Promise<void> {
    this.startCalls.push(containerId);
    if (this.startGate) {
      await this.startGate;
    }
    if (this.startError) {
      throw this.startError;
    }
    const state = this.require(containerId);
    state.status = "running";
    state.running = true;
    state.startedAt = nowIso();
  }

  async inspect(containerId: string): Promise<RuntimeContainerState> {
    return structuredClone(this.require(containerId));
  }

  async list(labels: Readonly<Record<string, string>>): Promise<RuntimeContainerState[]> {
    return [...this.containers.values()]
      .filter((container) =>
        Object.entries(labels).every(([key, value]) => container.labels[key] === value),
      )
      .map((container) => structuredClone(container));
  }

  async stop(containerId: string, options: { gracePeriodMs: number }): Promise<void> {
    void options;
    this.stopCalls.push(containerId);
    const state = this.containers.get(containerId);
    if (!state) {
      return;
    }
    state.status = "exited";
    state.running = false;
    state.exitCode = 143;
    state.finishedAt = nowIso();
  }

  async remove(containerId: string): Promise<void> {
    this.removeCalls.push(containerId);
    this.containers.delete(containerId);
  }

  async logs(
    containerId: string,
    options: { tailLines: number; maxBytes: number },
  ): Promise<RuntimeContainerLogs> {
    void containerId;
    void options;
    return this.logsValue;
  }

  async exec(containerId: string, options: ContainerExecOptions): Promise<ContainerExecResult> {
    this.execCalls.push({ containerId, options: structuredClone(options) });
    this.require(containerId);
    if (this.execHandler) {
      return this.execHandler(containerId, options);
    }
    return structuredClone(this.execResult);
  }

  async close(): Promise<void> {
    return Promise.resolve();
  }

  exit(containerId: string, exitCode: number, oomKilled = false): void {
    const state = this.require(containerId);
    state.status = "exited";
    state.running = false;
    state.exitCode = exitCode;
    state.oomKilled = oomKilled;
    state.finishedAt = nowIso();
  }

  installContainer(spec: ContainerSpec, overrides: Partial<RuntimeContainerState> = {}): string {
    const id = `adopted-${this.nextId++}`;
    const state: RuntimeContainerState = {
      id,
      name: `kairo-job-${spec.jobId}`,
      image: spec.image,
      status: "running",
      running: true,
      exitCode: null,
      oomKilled: false,
      error: null,
      createdAt: nowIso(),
      startedAt: nowIso(),
      finishedAt: null,
      labels: { ...spec.labels },
      mounts: [
        {
          type: "bind",
          source: spec.workspace.hostPath,
          destination: spec.workspace.containerPath,
          readOnly: false,
        },
      ],
      ...overrides,
    };
    this.containers.set(id, state);
    return id;
  }

  private require(containerId: string): RuntimeContainerState {
    const state = this.containers.get(containerId);
    if (!state) {
      throw new RuntimeError("CONTAINER_NOT_FOUND", `Unknown container ${containerId}`);
    }
    return state;
  }
}

export class FakeTransport implements ControlPlaneTransport {
  readonly sent: WorkerInboundMessage[] = [];
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  started = false;
  stopped = false;
  sendEnabled = true;
  private messageHandler: ((text: string) => void) | undefined;
  private closeHandler: ((info: TransportCloseInfo) => void) | undefined;

  start(): void {
    this.started = true;
  }

  send(messageValue: WorkerInboundMessage): boolean {
    if (!this.sendEnabled) {
      return false;
    }
    this.sent.push(messageValue);
    return true;
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.closeHandler?.({ code: code ?? 1000, reason: reason ?? "", willReconnect: false });
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }

  onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (info: TransportCloseInfo) => void): void {
    this.closeHandler = handler;
  }

  emit(messageValue: WorkerServerMessage): void {
    this.messageHandler?.(JSON.stringify(messageValue));
  }

  emitRaw(text: string): void {
    this.messageHandler?.(text);
  }

  emitClose(info: TransportCloseInfo): void {
    this.closeHandler?.(info);
  }

  types(): string[] {
    return this.sent.map((messageValue) => messageValue.type);
  }

  last<T extends WorkerInboundMessage["type"]>(
    type: T,
  ): Extract<WorkerInboundMessage, { type: T }> | undefined {
    for (let index = this.sent.length - 1; index >= 0; index -= 1) {
      const messageValue = this.sent[index];
      if (messageValue?.type === type) {
        return messageValue as Extract<WorkerInboundMessage, { type: T }>;
      }
    }
    return undefined;
  }
}

export async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
