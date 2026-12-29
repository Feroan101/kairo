import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface ContainerUser {
  uid: number;
  gid: number;
}

export interface DockerConnection {
  socketPath?: string | undefined;
  host?: string | undefined;
  port?: number | undefined;
  protocol?: "http" | "https" | undefined;
}

export interface WorkerConfig {
  controlPlaneUrl: string;
  workerToken: string;
  runtime: DockerConnection;
  runtimeName: string;
  runtimeImage: string;
  allowedRuntimeImages: readonly string[];
  containerCommand: readonly string[];
  containerEnvironment: Readonly<Record<string, string>>;
  containerUser: ContainerUser;
  toolUser: ContainerUser;
  workspaceRoot: string;
  cpuCores: number;
  memoryBytes: number;
  pidsLimit: number;
  timeoutMs: number;
  stopGraceMs: number;
  pollIntervalMs: number;
  outputTailBytes: number;
  network: "none";
  credentialInjection: boolean;
  maxConcurrentExecutions: number;
  leaseRenewIntervalMs: number;
  reconcileDelayMs: number;
  labels: Readonly<Record<string, string>>;
  logLevel: string;
}

const LABEL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LOG_LEVELS = new Set(["fatal", "error", "warn", "info", "debug", "trace", "silent"]);

function fail(variable: string, message: string): never {
  throw new Error(`Invalid ${variable}: ${message}`);
}

function readString(env: NodeJS.ProcessEnv, variable: string, fallback?: string): string {
  const value = env[variable]?.trim();
  if (value) {
    return value;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  return fail(variable, "a value is required");
}

function readOptionalString(env: NodeJS.ProcessEnv, variable: string): string | undefined {
  const value = env[variable]?.trim();
  return value || undefined;
}

function readInteger(
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[variable]?.trim();
  if (!raw) {
    return fallback;
  }
  if (!/^-?\d+$/.test(raw)) {
    fail(variable, "must be an integer");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail(variable, `must be between ${minimum} and ${maximum}`);
  }
  return value;
}

function readNumber(
  env: NodeJS.ProcessEnv,
  variable: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[variable]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    fail(variable, `must be between ${minimum} and ${maximum}`);
  }
  return value;
}

function readBoolean(env: NodeJS.ProcessEnv, variable: string, fallback: boolean): boolean {
  const raw = env[variable]?.trim();
  if (!raw) {
    return fallback;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return fail(variable, "must be true or false");
}

function parseJsonArray(env: NodeJS.ProcessEnv, variable: string): string[] | undefined {
  const raw = env[variable]?.trim();
  if (!raw) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(variable, "must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    fail(variable, "must be a non-empty JSON array");
  }
  return parsed.map((value, index) => {
    if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
      fail(variable, `entry ${index} must be a non-empty string without NUL bytes`);
    }
    return value;
  });
}

function parseLabels(env: NodeJS.ProcessEnv, variable: string): Record<string, string> {
  const raw = env[variable]?.trim();
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(variable, "must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail(variable, "must be a JSON object");
  }
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!LABEL_KEY_PATTERN.test(key) || typeof value !== "string" || value.length > 256) {
      fail(variable, `invalid label ${key}`);
    }
    labels[key] = value;
  }
  return labels;
}

function parseEnvironment(env: NodeJS.ProcessEnv, variable: string): Record<string, string> {
  const raw = env[variable]?.trim();
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(variable, "must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    fail(variable, "must be a JSON object");
  }
  const values: Record<string, string> = {};
  let totalBytes = 0;
  for (const [key, value] of Object.entries(parsed)) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) ||
      typeof value !== "string" ||
      value.includes("\0")
    ) {
      fail(variable, `invalid environment entry ${key}`);
    }
    totalBytes += Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8");
    if (totalBytes > 1_048_576) {
      fail(variable, "environment exceeds the maximum size");
    }
    values[key] = value;
  }
  return values;
}

function parseAllowedImages(env: NodeJS.ProcessEnv, variable: string, fallback: string): string[] {
  const raw = env[variable]?.trim();
  const values = raw
    ? raw
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
    : [fallback, "kairo-harness-coding:local"];
  const unique = [...new Set(values)];
  for (const image of unique) {
    if (image.includes("\0") || image.includes("\n") || image.length > 512) {
      fail(variable, "contains an invalid image reference");
    }
  }
  return unique;
}

function parseContainerUser(value: string): ContainerUser {
  const match = /^(0|[1-9]\d{0,9})(?::(0|[1-9]\d{0,9}))?$/.exec(value);
  if (!match) {
    throw new Error(
      "Invalid KAIRO_CONTAINER_USER: expected a numeric uid or uid:gid without a root user",
    );
  }
  const uid = Number(match[1]);
  const gid = Number(match[2] ?? match[1]);
  if (uid === 0 || gid === 0) {
    throw new Error("Invalid KAIRO_CONTAINER_USER: execution containers must not run as root");
  }
  return { uid, gid };
}

function defaultContainerUser(env: NodeJS.ProcessEnv): ContainerUser {
  const configured = readOptionalString(env, "KAIRO_CONTAINER_USER");
  if (configured) {
    return parseContainerUser(configured);
  }
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (uid !== undefined && gid !== undefined && uid > 0 && gid > 0) {
    return { uid, gid };
  }
  return { uid: 10_001, gid: 10_001 };
}

function defaultToolUser(env: NodeJS.ProcessEnv, containerUser: ContainerUser): ContainerUser {
  const configured = readOptionalString(env, "KAIRO_TOOL_USER");
  const fallbackUid = containerUser.uid === 10_001 ? 10_002 : 10_001;
  let uid = fallbackUid;
  if (configured) {
    if (!/^[1-9]\d{0,9}$/.test(configured)) {
      fail("KAIRO_TOOL_USER", "expected a positive numeric non-root uid");
    }
    uid = Number(configured);
    if (!Number.isSafeInteger(uid) || uid > 2_147_483_647) {
      fail("KAIRO_TOOL_USER", "uid is out of range");
    }
  }
  if (uid === 0) {
    fail("KAIRO_TOOL_USER", "tool processes must not run as root");
  }
  if (uid === containerUser.uid) {
    fail(
      "KAIRO_TOOL_USER",
      "must differ from KAIRO_CONTAINER_USER; same-UID isolation is not isolation",
    );
  }
  return { uid, gid: containerUser.gid };
}

function assertContainerIdentity(containerUser: ContainerUser): void {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  if (uid !== undefined && uid !== 0) {
    if (containerUser.uid !== uid || (gid !== undefined && containerUser.gid !== gid)) {
      fail(
        "KAIRO_CONTAINER_USER",
        "a non-root worker must use its own uid and primary gid as KAIRO_CONTAINER_USER so owner-only harness channels are readable",
      );
    }
  }
}

function parseDockerHost(value: string | undefined): DockerConnection | undefined {
  if (!value) {
    return undefined;
  }
  if (value.startsWith("unix://")) {
    const path = value.slice("unix://".length);
    if (!path || !isAbsolute(path)) {
      throw new Error("Invalid DOCKER_HOST: unix socket path must be absolute");
    }
    return { socketPath: path };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid DOCKER_HOST: expected unix://, http://, https://, or tcp:// URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "tcp:") {
    throw new Error("Invalid DOCKER_HOST: unsupported protocol");
  }
  const port = url.port ? Number(url.port) : 2375;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Invalid DOCKER_HOST: invalid port");
  }
  const protocol = url.protocol === "https:" ? "https" : "http";
  return { host: url.hostname, port, protocol };
}

function runtimeConnection(env: NodeJS.ProcessEnv): DockerConnection {
  const socket = readOptionalString(env, "KAIRO_RUNTIME_SOCKET");
  if (socket) {
    if (!isAbsolute(socket)) {
      throw new Error("Invalid KAIRO_RUNTIME_SOCKET: path must be absolute");
    }
    return { socketPath: socket };
  }
  return (
    parseDockerHost(readOptionalString(env, "DOCKER_HOST")) ?? {
      socketPath: "/var/run/docker.sock",
    }
  );
}

function validateNetwork(value: string): "none" {
  if (value !== "none") {
    throw new Error(
      "Invalid KAIRO_CONTAINER_NETWORK: the initial runtime only supports the none network policy",
    );
  }
  return value;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const controlPlaneUrl = readString(
    env,
    "KAIRO_CONTROL_PLANE_URL",
    "ws://127.0.0.1:3000/v1/workers/connect",
  );
  let url: URL;
  try {
    url = new URL(controlPlaneUrl);
  } catch {
    throw new Error("Invalid KAIRO_CONTROL_PLANE_URL: must be a valid WebSocket URL");
  }
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("Invalid KAIRO_CONTROL_PLANE_URL: protocol must be ws or wss");
  }

  const workerToken = readString(env, "KAIRO_WORKER_TOKEN");
  const runtimeImage = readString(env, "KAIRO_RUNTIME_IMAGE", "kairo-harness:local");
  if (runtimeImage.includes("\0") || runtimeImage.includes("\n")) {
    throw new Error("Invalid KAIRO_RUNTIME_IMAGE: image reference contains invalid characters");
  }
  const allowedRuntimeImages = parseAllowedImages(
    env,
    "KAIRO_ALLOWED_RUNTIME_IMAGES",
    runtimeImage,
  );
  if (!allowedRuntimeImages.includes(runtimeImage)) {
    throw new Error("Invalid KAIRO_RUNTIME_IMAGE: image is not in KAIRO_ALLOWED_RUNTIME_IMAGES");
  }
  const containerEnvironment = parseEnvironment(env, "KAIRO_CONTAINER_ENV");
  const containerUser = defaultContainerUser(env);
  assertContainerIdentity(containerUser);
  const toolUser = defaultToolUser(env, containerUser);

  const logLevel = readString(env, "KAIRO_LOG_LEVEL", "info");
  if (!LOG_LEVELS.has(logLevel)) {
    throw new Error("Invalid KAIRO_LOG_LEVEL: unsupported log level");
  }

  const workspaceRoot = readString(
    env,
    "KAIRO_WORKSPACE_ROOT",
    join(tmpdir(), "kairo-worker", "workspaces"),
  );
  if (!isAbsolute(workspaceRoot)) {
    throw new Error("Invalid KAIRO_WORKSPACE_ROOT: path must be absolute");
  }

  return {
    controlPlaneUrl,
    workerToken,
    runtime: runtimeConnection(env),
    runtimeName: readString(env, "KAIRO_WORKER_RUNTIME_NAME", "docker"),
    runtimeImage,
    allowedRuntimeImages,
    containerCommand: parseJsonArray(env, "KAIRO_CONTAINER_COMMAND") ?? [
      "python",
      "-m",
      "kairo_harness",
    ],
    containerEnvironment,
    containerUser,
    toolUser,
    workspaceRoot,
    cpuCores: readNumber(env, "KAIRO_CONTAINER_CPU_CORES", 1, 0.1, 64),
    memoryBytes: readInteger(
      env,
      "KAIRO_CONTAINER_MEMORY_BYTES",
      1_073_741_824,
      16_777_216,
      1_099_511_627_776,
    ),
    pidsLimit: readInteger(env, "KAIRO_CONTAINER_PIDS_LIMIT", 256, 16, 1_000_000),
    timeoutMs: readInteger(env, "KAIRO_CONTAINER_TIMEOUT_SECONDS", 3_600, 1, 604_800) * 1_000,
    stopGraceMs: readInteger(env, "KAIRO_CONTAINER_STOP_GRACE_SECONDS", 10, 1, 300) * 1_000,
    pollIntervalMs: readInteger(env, "KAIRO_CONTAINER_POLL_INTERVAL_MS", 1_000, 100, 60_000),
    outputTailBytes: readInteger(
      env,
      "KAIRO_CONTAINER_OUTPUT_TAIL_BYTES",
      16_384,
      1_024,
      1_048_576,
    ),
    network: validateNetwork(readString(env, "KAIRO_CONTAINER_NETWORK", "none")),
    credentialInjection: readBoolean(env, "KAIRO_ALLOW_CONTAINER_CREDENTIALS", false),
    maxConcurrentExecutions: readInteger(
      env,
      "KAIRO_WORKER_MAX_CONCURRENT_EXECUTIONS",
      4,
      1,
      1_000,
    ),
    leaseRenewIntervalMs: readInteger(env, "KAIRO_LEASE_RENEW_INTERVAL_MS", 15_000, 1_000, 60_000),
    reconcileDelayMs: readInteger(env, "KAIRO_WORKER_RECONCILE_DELAY_MS", 30_000, 0, 300_000),
    labels: parseLabels(env, "KAIRO_WORKER_LABELS"),
    logLevel,
  };
}
