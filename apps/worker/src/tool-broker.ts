import { chmod, chown, lstat, mkdir, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { posix } from "node:path";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { assertTrustedHarnessPath } from "./harness.ts";
import { errorMessage, RuntimeError } from "./runtime/errors.ts";
import type { RuntimeBackend } from "./runtime/types.ts";

const REQUEST_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$";
const DEFAULT_TIMEOUT_SECONDS = 60;
const MAX_TIMEOUT_SECONDS = 600;
const MAX_REQUEST_BYTES = 65_536;
const MAX_UNIX_SOCKET_PATH_BYTES = 106;
const MAX_ACTIVE_CONNECTIONS = 64;
const DEFAULT_MAX_CONCURRENT_EXEC = 16;
const WORKSPACE_CONTAINER_DIRECTORY = "/workspace";
const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin";
const ALLOWED_ENV_KEYS = new Set(["PATH", "HOME", "LANG", "LC_ALL", "PYTHONUNBUFFERED"]);

export const ToolExecRequestSchema = Type.Object(
  {
    schemaVersion: Type.Literal("1.0.0"),
    requestId: Type.String({ minLength: 1, maxLength: 128, pattern: REQUEST_ID_PATTERN }),
    argv: Type.Array(Type.String({ minLength: 1, maxLength: 8192 }), {
      minItems: 1,
      maxItems: 128,
    }),
    cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    timeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_TIMEOUT_SECONDS })),
  },
  { additionalProperties: false },
);

export interface ToolExecSuccess {
  schemaVersion: "1.0.0";
  requestId: string;
  ok: true;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface ToolExecFailure {
  schemaVersion: "1.0.0";
  requestId: string | null;
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export type ToolExecResponse = ToolExecSuccess | ToolExecFailure;

export interface ToolBrokerLogger {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
  error(payload: Record<string, unknown>, message: string): void;
}

export interface ToolExecutionBrokerOptions {
  backend: RuntimeBackend;
  logger: ToolBrokerLogger;
  hostIpcDirectory: string;
  hostSocket: string;
  containerUser: { uid: number; gid: number };
  toolUser: { uid: number; gid: number };
  baseEnvironment?: Readonly<Record<string, string>>;
  maxConcurrentExec?: number;
  getContainerId: () => string | undefined;
  isStopping: () => boolean;
}

function failure(requestId: string | null, code: string, message: string): ToolExecFailure {
  return {
    schemaVersion: "1.0.0",
    requestId,
    ok: false,
    error: { code, message: message.slice(0, 500).replace(/[\0\r\n]+/g, " ") },
  };
}

function resolveWorkingDirectory(requested: string | undefined): string | undefined {
  const candidate = requested ?? WORKSPACE_CONTAINER_DIRECTORY;
  if (candidate.includes("\0") || !posix.isAbsolute(candidate)) {
    return undefined;
  }
  const resolved = posix.resolve(candidate);
  if (
    resolved !== WORKSPACE_CONTAINER_DIRECTORY &&
    !resolved.startsWith(`${WORKSPACE_CONTAINER_DIRECTORY}/`)
  ) {
    return undefined;
  }
  return resolved;
}

export class ToolExecutionBroker {
  private readonly backend: RuntimeBackend;
  private readonly logger: ToolBrokerLogger;
  private readonly hostIpcDirectory: string;
  private readonly hostSocket: string;
  private readonly containerUser: { uid: number; gid: number };
  private readonly toolUser: { uid: number; gid: number };
  private readonly baseEnvironment: Readonly<Record<string, string>>;
  private readonly maxConcurrentExec: number;
  private readonly getContainerId: () => string | undefined;
  private readonly isStopping: () => boolean;
  private readonly sockets = new Set<Socket>();
  private server?: Server;
  private activeExecs = 0;
  private closed = false;

  constructor(options: ToolExecutionBrokerOptions) {
    this.backend = options.backend;
    this.logger = options.logger;
    this.hostIpcDirectory = options.hostIpcDirectory;
    this.hostSocket = options.hostSocket;
    this.containerUser = options.containerUser;
    this.toolUser = options.toolUser;
    this.baseEnvironment = options.baseEnvironment ?? {};
    this.maxConcurrentExec = options.maxConcurrentExec ?? DEFAULT_MAX_CONCURRENT_EXEC;
    this.getContainerId = options.getContainerId;
    this.isStopping = options.isStopping;
  }

  async start(): Promise<void> {
    if (this.closed) {
      throw new RuntimeError("CONTAINER_OPERATION_FAILED", "Tool broker is closed");
    }
    if (this.server) {
      return;
    }
    if (
      Buffer.byteLength(this.hostSocket, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES ||
      !this.hostSocket.startsWith("/")
    ) {
      throw new RuntimeError(
        "HARNESS_CHANNEL_UNTRUSTED",
        "Tool broker socket path is invalid or too long",
      );
    }

    await mkdir(this.hostIpcDirectory, { recursive: true, mode: 0o700 });
    await assertTrustedHarnessPath(this.hostIpcDirectory, "directory");
    if (process.getuid?.() === 0) {
      await chown(this.hostIpcDirectory, this.containerUser.uid, this.containerUser.gid);
    }
    await chmod(this.hostIpcDirectory, 0o700);

    try {
      const existing = await lstat(this.hostSocket);
      if (existing.isSymbolicLink() || !existing.isSocket()) {
        throw new RuntimeError(
          "HARNESS_CHANNEL_UNTRUSTED",
          "Refusing to replace a non-socket file at the tool broker socket path",
        );
      }
      await rm(this.hostSocket, { force: true });
    } catch (error) {
      if (
        !(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      ) {
        throw error;
      }
    }

    const server = createServer({ allowHalfOpen: true }, (socket) => this.handleConnection(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.hostSocket);
    });

    try {
      if (process.getuid?.() === 0) {
        await chown(this.hostSocket, this.containerUser.uid, this.containerUser.gid);
      }
      await chmod(this.hostSocket, 0o600);
      await assertTrustedHarnessPath(this.hostSocket, "socket");
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();

    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }

    try {
      const info = await lstat(this.hostSocket);
      if (!info.isSymbolicLink() && info.isSocket()) {
        await rm(this.hostSocket, { force: true });
      }
    } catch (error) {
      if (
        !(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      ) {
        this.logger.warn(
          { err: error, event: "tool_broker.socket_cleanup_failed" },
          "Failed to remove tool broker socket file",
        );
      }
    }
  }

  private handleConnection(socket: Socket): void {
    socket.setNoDelay(true);
    socket.on("error", () => {
      socket.destroy();
    });

    if (this.closed || this.sockets.size >= MAX_ACTIVE_CONNECTIONS) {
      this.reply(socket, failure(null, "BROKER_UNAVAILABLE", "Tool broker is unavailable"));
      return;
    }
    this.sockets.add(socket);

    const chunks: Buffer[] = [];
    let bytes = 0;
    let handled = false;

    socket.on("data", (chunk: Buffer | string) => {
      if (handled || this.closed) {
        return;
      }
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const newlineIndex = buffer.indexOf(0x0a);
      if (newlineIndex === -1 && bytes + buffer.length > MAX_REQUEST_BYTES) {
        handled = true;
        socket.pause();
        this.reply(socket, failure(null, "INVALID_REQUEST", "Request exceeds maximum size"));
        return;
      }
      bytes += buffer.length;
      chunks.push(buffer);
      if (newlineIndex !== -1) {
        handled = true;
        socket.pause();
        const combined = Buffer.concat(chunks, bytes);
        const line = combined.subarray(0, newlineIndex).toString("utf8");
        if (combined.length > MAX_REQUEST_BYTES) {
          this.reply(socket, failure(null, "INVALID_REQUEST", "Request exceeds maximum size"));
          return;
        }
        void this.handleLine(socket, line);
      }
    });

    socket.once("close", () => {
      this.sockets.delete(socket);
    });
  }

  private async handleLine(socket: Socket, line: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.reply(socket, failure(null, "INVALID_REQUEST", "Request is not valid JSON"));
      return;
    }

    if (!Value.Check(ToolExecRequestSchema, parsed)) {
      this.reply(socket, failure(null, "INVALID_REQUEST", "Invalid tool execution request"));
      return;
    }
    const request = parsed;
    if (request.argv.some((argument) => argument.includes("\0"))) {
      this.reply(socket, failure(null, "INVALID_REQUEST", "Arguments must not contain NUL bytes"));
      return;
    }

    const cwd = resolveWorkingDirectory(request.cwd);
    if (cwd === undefined) {
      this.reply(
        socket,
        failure(request.requestId, "INVALID_REQUEST", "cwd must be inside /workspace"),
      );
      return;
    }

    if (this.closed || this.isStopping()) {
      this.reply(socket, failure(request.requestId, "BROKER_STOPPING", "Tool broker is stopping"));
      return;
    }

    const containerId = this.getContainerId();
    if (!containerId) {
      this.reply(
        socket,
        failure(request.requestId, "CONTAINER_NOT_READY", "Execution container is not running"),
      );
      return;
    }

    if (this.activeExecs >= this.maxConcurrentExec) {
      this.reply(
        socket,
        failure(request.requestId, "BROKER_BUSY", "Too many concurrent tool executions"),
      );
      return;
    }

    const timeoutSeconds = request.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    this.activeExecs += 1;
    try {
      const result = await this.backend.exec(containerId, {
        command: [
          "timeout",
          "--signal=TERM",
          "--kill-after=2",
          String(timeoutSeconds),
          ...request.argv,
        ],
        user: `${this.toolUser.uid}:${this.toolUser.gid}`,
        workingDir: cwd,
        environment: this.execEnvironment(),
        timeoutMs: timeoutSeconds * 1000 + 10_000,
      });
      this.reply(socket, {
        schemaVersion: "1.0.0",
        requestId: request.requestId,
        ok: true,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        truncated: result.truncated,
      });
    } catch (error) {
      this.logger.warn(
        { err: error, event: "tool_broker.exec_failed" },
        "Brokered tool execution failed",
      );
      this.reply(
        socket,
        failure(request.requestId, "EXEC_FAILED", errorMessage(error) || "Tool execution failed"),
      );
    } finally {
      this.activeExecs -= 1;
    }
  }

  private execEnvironment(): Record<string, string> {
    const environment: Record<string, string> = {
      PATH: DEFAULT_PATH,
      HOME: "/tmp",
    };
    for (const [key, value] of Object.entries(this.baseEnvironment)) {
      if (ALLOWED_ENV_KEYS.has(key)) {
        environment[key] = value;
      } else {
        environment[key] = "";
      }
    }
    return environment;
  }

  private reply(socket: Socket, response: ToolExecResponse): void {
    if (socket.destroyed || !socket.writable) {
      socket.destroy();
      return;
    }
    socket.end(`${JSON.stringify(response)}\n`);
  }
}
