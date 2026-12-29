import { PassThrough } from "node:stream";
import type { Container, ContainerInfo, ContainerInspectInfo, MountSettings } from "dockerode";
import Dockerode from "dockerode";
import type { DockerConnection } from "../config.ts";
import { errorMessage, RuntimeError } from "./errors.ts";
import type {
  ContainerExecOptions,
  ContainerExecResult,
  ContainerSpec,
  RuntimeBackend,
  RuntimeContainerLogs,
  RuntimeContainerState,
  RuntimeContainerStatus,
  RuntimeInfo,
  RuntimeMount,
} from "./types.ts";
import { validateContainerExec, validateContainerSpec } from "./validation.ts";

const MAX_TAIL_LINES = 2_000;
const MAX_LOG_BYTES = 1_048_576;

const MAX_EXEC_STREAM_BYTES = 262_144;
const EXEC_INSPECT_POLL_MS = 50;
const EXEC_INSPECT_SETTLE_MS = 3_000;

interface ExecInspectSnapshot {
  ExitCode?: number | null;
  Running?: boolean;
}

function sliceUtf8(value: Buffer, maxBytes: number): string {
  if (value.length <= maxBytes) return value.toString("utf8");
  let end = maxBytes;
  while (end > 0 && ((value[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  if (end === 0) return "";
  const first = value[end] ?? 0;
  const sequenceLength =
    first < 0x80 ? 1 : first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
  const cut = end + sequenceLength > maxBytes ? end : maxBytes;
  return value.subarray(0, cut).toString("utf8");
}

export interface DockerRuntimeOptions {
  connection: DockerConnection;
  docker?: Dockerode;
}

interface DockerLogBuffer {
  stdout: string;
  stderr: string;
  truncated: boolean;
  bytes: number;
}

function dockerStatus(status: string): RuntimeContainerStatus {
  if (status === "created" || status === "running" || status === "exited" || status === "dead") {
    return status;
  }
  if (status === "paused" || status === "restarting" || status === "removing") {
    return "unknown";
  }
  return "unknown";
}

function mapMounts(mounts: ContainerInspectInfo["Mounts"]): RuntimeMount[] {
  return mounts.map((mount) => ({
    type: mount.Type,
    source: mount.Source,
    destination: mount.Destination,
    readOnly: !mount.RW,
  }));
}

function mapInspect(info: ContainerInspectInfo): RuntimeContainerState {
  const status = dockerStatus(info.State.Status);
  return {
    id: info.Id,
    name: info.Name.replace(/^\//, ""),
    image: info.Config.Image,
    status,
    running: info.State.Running,
    exitCode: status === "exited" || status === "dead" ? info.State.ExitCode : null,
    oomKilled: info.State.OOMKilled,
    error: info.State.Error || null,
    createdAt: info.Created,
    startedAt: info.State.StartedAt || null,
    finishedAt: info.State.FinishedAt || null,
    labels: info.Config.Labels ?? {},
    mounts: mapMounts(info.Mounts),
  };
}

function mapListed(info: ContainerInfo): RuntimeContainerState {
  return {
    id: info.Id,
    name: (info.Names[0] ?? "").replace(/^\//, ""),
    image: info.Image,
    status: dockerStatus(info.State),
    running: info.State === "running",
    exitCode: null,
    oomKilled: false,
    error: null,
    createdAt: new Date(info.Created * 1000).toISOString(),
    startedAt: null,
    finishedAt: null,
    labels: info.Labels ?? {},
    mounts: [],
  };
}

function dockerError(error: unknown, operation: string): RuntimeError {
  const statusCode =
    typeof error === "object" && error !== null && "statusCode" in error
      ? (error as { statusCode?: unknown }).statusCode
      : undefined;
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === "ENOENT" || code === "ECONNREFUSED" || code === "EACCES") {
    return new RuntimeError("RUNTIME_UNAVAILABLE", "Container runtime is unavailable", {
      retryable: true,
      cause: error,
    });
  }
  if (statusCode === 404) {
    return new RuntimeError("CONTAINER_NOT_FOUND", "Container was not found", {
      cause: error,
    });
  }
  if (statusCode === 409) {
    return new RuntimeError("CONTAINER_CONFLICT", "Container operation conflicts with its state", {
      retryable: true,
      cause: error,
    });
  }
  return new RuntimeError(
    "CONTAINER_OPERATION_FAILED",
    `Container runtime ${operation} failed: ${errorMessage(error)}`,
    { retryable: true, cause: error },
  );
}

function appendUtf8(
  current: string,
  addition: string,
  remaining: number,
): { value: string; remaining: number; truncated: boolean } {
  if (remaining <= 0) {
    return { value: current, remaining: 0, truncated: addition.length > 0 };
  }
  const bytes = Buffer.from(addition, "utf8");
  if (bytes.length <= remaining) {
    return { value: current + addition, remaining: remaining - bytes.length, truncated: false };
  }
  const slice = bytes.subarray(0, remaining).toString("utf8");
  return { value: current + slice, remaining: 0, truncated: true };
}

function demultiplexLogs(buffer: Buffer, maxBytes: number): DockerLogBuffer {
  let stdout = "";
  let stderr = "";
  let offset = 0;
  let remaining = maxBytes;
  let truncated = false;

  while (offset + 8 <= buffer.length) {
    const stream = buffer[offset];
    const size = buffer.readUInt32BE(offset + 4);
    if (stream === undefined || stream > 2 || offset + 8 + size > buffer.length) {
      break;
    }
    const payload = buffer.subarray(offset + 8, offset + 8 + size).toString("utf8");
    if (stream === 2) {
      const appended = appendUtf8(stderr, payload, remaining);
      stderr = appended.value;
      remaining = appended.remaining;
      truncated ||= appended.truncated;
    } else {
      const appended = appendUtf8(stdout, payload, remaining);
      stdout = appended.value;
      remaining = appended.remaining;
      truncated ||= appended.truncated;
    }
    offset += 8 + size;
  }

  if (offset === 0) {
    const appended = appendUtf8("", buffer.toString("utf8"), remaining);
    stdout = appended.value;
    remaining = appended.remaining;
    truncated = appended.truncated;
  } else if (offset < buffer.length) {
    truncated = true;
  }

  return {
    stdout,
    stderr,
    truncated,
    bytes: Buffer.byteLength(stdout, "utf8") + Buffer.byteLength(stderr, "utf8"),
  };
}

export function containerName(jobId: string): string {
  return `kairo-job-${jobId}`;
}

export class DockerRuntime implements RuntimeBackend {
  private readonly docker: Dockerode;

  constructor(options: DockerRuntimeOptions) {
    this.docker =
      options.docker ??
      new Dockerode({
        socketPath: options.connection.socketPath,
        host: options.connection.host,
        port: options.connection.port,
        protocol: options.connection.protocol,
      });
  }

  async info(): Promise<RuntimeInfo> {
    try {
      const info = (await this.docker.info()) as Record<string, unknown>;
      return {
        runtime: "docker",
        version: typeof info.ServerVersion === "string" ? info.ServerVersion : "unknown",
        os: typeof info.OSType === "string" ? info.OSType : "unknown",
        architecture: typeof info.Architecture === "string" ? info.Architecture : "unknown",
        cpuCount: typeof info.NCPU === "number" && info.NCPU > 0 ? Math.floor(info.NCPU) : 1,
        memoryBytes:
          typeof info.MemTotal === "number" && info.MemTotal > 0 ? Math.floor(info.MemTotal) : 0,
      };
    } catch (error) {
      throw dockerError(error, "info");
    }
  }

  async create(spec: ContainerSpec): Promise<RuntimeContainerState> {
    validateContainerSpec(spec);
    const tmpfsSize = Math.max(1_048_576, Math.floor(spec.resources.tmpfsBytes));
    try {
      const tmpfs: Record<string, string> = {
        "/tmp": `rw,noexec,nosuid,nodev,size=${tmpfsSize}`,
      };
      const container = (await this.docker.createContainer({
        name: containerName(spec.jobId),
        Image: spec.image,
        Cmd: [...spec.command],
        Env: Object.entries(spec.environment).map(([key, value]) => `${key}=${value}`),
        User: spec.user,
        WorkingDir: spec.workspace.containerPath,
        Labels: { ...spec.labels },
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
        NetworkDisabled: spec.network === "none",
        StopSignal: "SIGTERM",
        StopTimeout: Math.max(1, Math.ceil(spec.resources.timeoutMs / 1000)),
        HostConfig: {
          AutoRemove: false,
          Mounts: [
            {
              Type: "bind" as const,
              Source: spec.workspace.hostPath,
              Target: spec.workspace.containerPath,
              ReadOnly: spec.workspace.readOnly,
              BindOptions: {
                Propagation: "rprivate" as const,
              },
            },
            ...(spec.controlChannel
              ? ([
                  {
                    Type: "bind" as const,
                    Source: spec.controlChannel.hostPath,
                    Target: spec.controlChannel.containerPath,
                    ReadOnly: true,
                    BindOptions: {
                      Propagation: "rprivate" as const,
                    },
                  },
                ] satisfies MountSettings[])
              : []),
            ...(spec.outputChannel
              ? ([
                  {
                    Type: "bind" as const,
                    Source: spec.outputChannel.hostPath,
                    Target: spec.outputChannel.containerPath,
                    ReadOnly: false,
                    BindOptions: {
                      Propagation: "rprivate" as const,
                    },
                  },
                ] satisfies MountSettings[])
              : []),
            ...(spec.ipcChannel
              ? ([
                  {
                    Type: "bind" as const,
                    Source: spec.ipcChannel.hostPath,
                    Target: spec.ipcChannel.containerPath,
                    ReadOnly: false,
                    BindOptions: {
                      Propagation: "rprivate" as const,
                    },
                  },
                ] satisfies MountSettings[])
              : []),
          ],
          CapDrop: ["ALL"],
          CapAdd: [],
          SecurityOpt: ["no-new-privileges:true"],
          Privileged: false,
          ReadonlyRootfs: true,
          NetworkMode: "none",
          NanoCpus: Math.round(spec.resources.cpuCores * 1_000_000_000),
          Memory: spec.resources.memoryBytes,
          MemorySwap: spec.resources.memoryBytes,
          PidsLimit: spec.resources.pidsLimit,
          Init: true,
          OomKillDisable: false,
          Tmpfs: tmpfs,
          LogConfig: {
            Type: "json-file",
            Config: {
              "max-size": "1m",
              "max-file": "3",
            },
          },
        },
      })) as Container;
      return mapInspect(await container.inspect());
    } catch (error) {
      throw dockerError(error, "create");
    }
  }

  async start(containerId: string): Promise<void> {
    try {
      await this.docker.getContainer(containerId).start();
    } catch (error) {
      const statusCode =
        typeof error === "object" && error !== null && "statusCode" in error
          ? (error as { statusCode?: unknown }).statusCode
          : undefined;
      if (statusCode === 304) {
        return;
      }
      throw dockerError(error, "start");
    }
  }

  async inspect(containerId: string): Promise<RuntimeContainerState> {
    try {
      return mapInspect(await this.docker.getContainer(containerId).inspect());
    } catch (error) {
      throw dockerError(error, "inspect");
    }
  }

  async list(labels: Readonly<Record<string, string>>): Promise<RuntimeContainerState[]> {
    const filters = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
    if (filters.length === 0) {
      throw new RuntimeError("INVALID_CONTAINER_SPEC", "At least one label filter is required");
    }
    try {
      const containers = await this.docker.listContainers({
        all: true,
        filters: { label: filters },
      });
      return containers.map(mapListed);
    } catch (error) {
      throw dockerError(error, "list");
    }
  }

  async stop(containerId: string, options: { gracePeriodMs: number }): Promise<void> {
    try {
      await this.docker.getContainer(containerId).stop({
        t: Math.max(1, Math.ceil(options.gracePeriodMs / 1000)),
      });
    } catch (error) {
      const status = this.statusCode(error);
      if (status === 304 || status === 404) {
        return;
      }
      throw dockerError(error, "stop");
    }
  }

  async remove(containerId: string): Promise<void> {
    try {
      await this.docker.getContainer(containerId).remove({ force: true, v: true });
    } catch (error) {
      if (this.statusCode(error) === 404) {
        return;
      }
      throw dockerError(error, "remove");
    }
  }

  async logs(
    containerId: string,
    options: { tailLines: number; maxBytes: number },
  ): Promise<RuntimeContainerLogs> {
    try {
      const buffer = await this.docker.getContainer(containerId).logs({
        stdout: true,
        stderr: true,
        follow: false,
        tail: Math.max(1, Math.min(options.tailLines, MAX_TAIL_LINES)),
        timestamps: false,
      });
      return demultiplexLogs(buffer, Math.max(1, Math.min(options.maxBytes, MAX_LOG_BYTES)));
    } catch (error) {
      throw dockerError(error, "logs");
    }
  }

  async exec(containerId: string, options: ContainerExecOptions): Promise<ContainerExecResult> {
    validateContainerExec(options);
    const timeoutMs = Math.ceil(options.timeoutMs);
    try {
      const container = this.docker.getContainer(containerId);
      const containerInfo = await container.inspect();
      const environment: Record<string, string> = {};
      const inherited: unknown = containerInfo.Config?.Env;
      if (Array.isArray(inherited)) {
        for (const entry of inherited) {
          if (typeof entry !== "string") continue;
          const separator = entry.indexOf("=");
          const key = separator === -1 ? entry : entry.slice(0, separator);
          if (/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) {
            environment[key] = "";
          }
        }
      }
      if (environment.PATH === "") {
        environment.PATH = "/usr/local/bin:/usr/bin:/bin";
      }
      for (const [key, value] of Object.entries(options.environment ?? {})) {
        environment[key] = value;
      }
      const exec = await container.exec({
        Cmd: [...options.command],
        User: options.user,
        ...(options.workingDir !== undefined ? { WorkingDir: options.workingDir } : {}),
        Env: Object.entries(environment).map(([key, value]) => `${key}=${value}`),
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
      });
      const stream = await exec.start({ hijack: true, stdin: false });
      const out = new PassThrough();
      const err = new PassThrough();

      let stdout = "";
      let stderr = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncated = false;
      let timerFired = false;

      out.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = MAX_EXEC_STREAM_BYTES - stdoutBytes;
        if (remaining <= 0) {
          if (buffer.length > 0) truncated = true;
          return;
        }
        stdout += sliceUtf8(buffer, remaining);
        stdoutBytes += Math.min(buffer.length, remaining);
        if (buffer.length > remaining) truncated = true;
      });
      err.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = MAX_EXEC_STREAM_BYTES - stderrBytes;
        if (remaining <= 0) {
          if (buffer.length > 0) truncated = true;
          return;
        }
        stderr += sliceUtf8(buffer, remaining);
        stderrBytes += Math.min(buffer.length, remaining);
        if (buffer.length > remaining) truncated = true;
      });

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error !== undefined && !timerFired) {
            out.destroy();
            err.destroy();
            reject(error);
          } else {
            queueMicrotask(() => resolve());
          }
        };
        const timer = setTimeout(() => {
          timerFired = true;
          stream.destroy();
        }, timeoutMs);
        timer.unref?.();

        stream.once("error", (error: unknown) => finish(error));
        stream.once("end", () => finish());
        stream.once("close", () => finish());
        this.docker.modem.demuxStream(stream, out, err);
      });

      let inspected = (await exec.inspect()) as ExecInspectSnapshot;
      if (timerFired && inspected.Running) {
        const deadline = Date.now() + EXEC_INSPECT_SETTLE_MS;
        while (inspected.Running && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, EXEC_INSPECT_POLL_MS));
          inspected = (await exec.inspect()) as ExecInspectSnapshot;
        }
      }
      const exitCode =
        typeof inspected.ExitCode === "number" && Number.isInteger(inspected.ExitCode)
          ? inspected.ExitCode
          : null;
      return {
        exitCode,
        stdout,
        stderr,
        timedOut: timerFired || exitCode === 124,
        truncated,
      };
    } catch (error) {
      if (error instanceof RuntimeError) throw error;
      throw dockerError(error, "exec");
    }
  }

  async close(): Promise<void> {
    return Promise.resolve();
  }

  private statusCode(error: unknown): unknown {
    return typeof error === "object" && error !== null && "statusCode" in error
      ? (error as { statusCode?: unknown }).statusCode
      : undefined;
  }
}

export type DockerContainer = Container;
