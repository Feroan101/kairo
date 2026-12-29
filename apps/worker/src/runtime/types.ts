export type RuntimeContainerStatus = "created" | "running" | "exited" | "dead" | "unknown";

export interface ContainerWorkspace {
  hostPath: string;
  containerPath: string;
  readOnly: boolean;
}

export interface ContainerResources {
  cpuCores: number;
  memoryBytes: number;
  pidsLimit: number;
  tmpfsBytes: number;
  timeoutMs: number;
}

export interface ContainerChannel {
  hostPath: string;
  containerPath: string;
}

export interface ContainerSpec {
  jobId: string;
  organizationId: string;
  executionId: string;
  agentId: string;
  workerId: string;
  image: string;
  command: readonly string[];
  environment: Readonly<Record<string, string>>;
  user: string;
  workspace: ContainerWorkspace;
  controlChannel?: ContainerChannel;
  outputChannel?: ContainerChannel;
  ipcChannel?: ContainerChannel;
  resources: ContainerResources;
  network: "none";
  labels: Readonly<Record<string, string>>;
}

export interface ContainerExecOptions {
  command: readonly string[];
  user: string;
  workingDir?: string;
  environment?: Readonly<Record<string, string>>;
  timeoutMs: number;
}

export interface ContainerExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface RuntimeMount {
  type: string;
  source: string;
  destination: string;
  readOnly: boolean;
}

export interface RuntimeContainerState {
  id: string;
  name: string;
  image: string;
  status: RuntimeContainerStatus;
  running: boolean;
  exitCode: number | null;
  oomKilled: boolean;
  error: string | null;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  labels: Readonly<Record<string, string>>;
  mounts: readonly RuntimeMount[];
}

export interface RuntimeContainerLogs {
  stdout: string;
  stderr: string;
  truncated: boolean;
  bytes: number;
}

export interface RuntimeInfo {
  runtime: string;
  version: string;
  os: string;
  architecture: string;
  cpuCount: number;
  memoryBytes: number;
}

export interface RuntimeBackend {
  info(): Promise<RuntimeInfo>;
  create(spec: ContainerSpec): Promise<RuntimeContainerState>;
  start(containerId: string): Promise<void>;
  inspect(containerId: string): Promise<RuntimeContainerState>;
  list(labels: Readonly<Record<string, string>>): Promise<RuntimeContainerState[]>;
  stop(containerId: string, options: { gracePeriodMs: number }): Promise<void>;
  remove(containerId: string): Promise<void>;
  logs(
    containerId: string,
    options: { tailLines: number; maxBytes: number },
  ): Promise<RuntimeContainerLogs>;
  exec(containerId: string, options: ContainerExecOptions): Promise<ContainerExecResult>;
  close(): Promise<void>;
}
