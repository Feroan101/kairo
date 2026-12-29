import { isAbsolute } from "node:path";
import { RuntimeError } from "./errors.ts";
import type { ContainerExecOptions, ContainerSpec, RuntimeContainerState } from "./types.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LABEL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENVIRONMENT_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const CONTAINER_USER_PATTERN = /^([1-9]\d{0,9}):([1-9]\d{0,9})$/;
const IMAGE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,511}$/;

function invalid(message: string): never {
  throw new RuntimeError("INVALID_CONTAINER_SPEC", message);
}

function validateChannel(
  channel: { hostPath: string; containerPath: string },
  expectedContainerPath: string,
  name: string,
  workspaceHostPath: string,
): void {
  if (!isAbsolute(channel.hostPath) || channel.hostPath.includes("\0")) {
    invalid(`${name} channel host path is invalid`);
  }
  if (channel.containerPath !== expectedContainerPath) {
    invalid(`${name} channel container path must be ${expectedContainerPath}`);
  }
  if (
    channel.hostPath === workspaceHostPath ||
    channel.hostPath.startsWith(`${workspaceHostPath}/`) ||
    workspaceHostPath.startsWith(`${channel.hostPath}/`)
  ) {
    invalid(`${name} channel must be outside the execution workspace`);
  }
}

function pathsOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function validateUuid(name: string, value: string): void {
  if (!UUID_PATTERN.test(value)) {
    invalid(`${name} must be a UUID`);
  }
}

function validateLabels(labels: Readonly<Record<string, string>>, name: string): void {
  for (const [key, value] of Object.entries(labels)) {
    if (!LABEL_KEY_PATTERN.test(key)) {
      invalid(`${name} contains an invalid key`);
    }
    if (value.length > 256 || value.includes("\0") || value.includes("\n")) {
      invalid(`${name} contains an invalid value`);
    }
  }
}

function validateEnvironment(environment: Readonly<Record<string, string>>): void {
  let totalBytes = 0;
  for (const [key, value] of Object.entries(environment)) {
    if (!ENVIRONMENT_KEY_PATTERN.test(key)) {
      invalid("environment contains an invalid key");
    }
    if (value.includes("\0")) {
      invalid("environment contains a NUL byte");
    }
    totalBytes += Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8");
  }
  if (totalBytes > 1_048_576) {
    invalid("environment exceeds the maximum size");
  }
}

export function validateContainerSpec(spec: ContainerSpec): void {
  validateUuid("jobId", spec.jobId);
  validateUuid("organizationId", spec.organizationId);
  validateUuid("executionId", spec.executionId);
  validateUuid("agentId", spec.agentId);
  validateUuid("workerId", spec.workerId);

  if (!IMAGE_PATTERN.test(spec.image)) {
    invalid("image reference is invalid");
  }
  if (spec.command.length === 0 || spec.command.length > 256) {
    invalid("command must contain between 1 and 256 arguments");
  }
  let commandBytes = 0;
  for (const argument of spec.command) {
    if (argument.length === 0 || argument.includes("\0")) {
      invalid("command contains an invalid argument");
    }
    commandBytes += Buffer.byteLength(argument, "utf8");
  }
  if (commandBytes > 65_536) {
    invalid("command exceeds the maximum size");
  }

  if (!CONTAINER_USER_PATTERN.test(spec.user)) {
    invalid("user must be a numeric non-root uid:gid");
  }
  const [, uid, gid] = CONTAINER_USER_PATTERN.exec(spec.user) ?? [];
  if (uid === "0" || gid === "0") {
    invalid("execution containers must not run as root");
  }

  if (!isAbsolute(spec.workspace.hostPath)) {
    invalid("workspace host path must be absolute");
  }
  if (spec.workspace.containerPath !== "/workspace") {
    invalid("workspace container path must be /workspace");
  }
  if (spec.workspace.hostPath.includes("\0")) {
    invalid("workspace host path is invalid");
  }
  if (spec.workspace.readOnly) {
    invalid("execution workspaces must be writable");
  }

  if (spec.controlChannel) {
    validateChannel(spec.controlChannel, "/kairo-control", "control", spec.workspace.hostPath);
  }
  if (spec.outputChannel) {
    validateChannel(spec.outputChannel, "/kairo-output", "output", spec.workspace.hostPath);
  }
  if (spec.ipcChannel) {
    validateChannel(spec.ipcChannel, "/kairo-ipc", "ipc", spec.workspace.hostPath);
  }
  if (
    spec.controlChannel &&
    spec.outputChannel &&
    pathsOverlap(spec.controlChannel.hostPath, spec.outputChannel.hostPath)
  ) {
    invalid("output channel must be separate from the control channel");
  }
  if (
    spec.controlChannel &&
    spec.ipcChannel &&
    pathsOverlap(spec.controlChannel.hostPath, spec.ipcChannel.hostPath)
  ) {
    invalid("ipc channel must be separate from the control channel");
  }
  if (
    spec.outputChannel &&
    spec.ipcChannel &&
    pathsOverlap(spec.outputChannel.hostPath, spec.ipcChannel.hostPath)
  ) {
    invalid("ipc channel must be separate from the output channel");
  }

  if (spec.resources.cpuCores < 0.1 || spec.resources.cpuCores > 64) {
    invalid("CPU limit is outside the supported range");
  }
  if (spec.resources.memoryBytes < 16_777_216 || spec.resources.memoryBytes > 1_099_511_627_776) {
    invalid("memory limit is outside the supported range");
  }
  if (spec.resources.pidsLimit < 16 || spec.resources.pidsLimit > 1_000_000) {
    invalid("process limit is outside the supported range");
  }
  if (
    spec.resources.tmpfsBytes < 1_048_576 ||
    spec.resources.tmpfsBytes > spec.resources.memoryBytes
  ) {
    invalid("temporary filesystem limit is outside the supported range");
  }
  if (spec.resources.timeoutMs < 1_000 || spec.resources.timeoutMs > 604_800_000) {
    invalid("execution timeout is outside the supported range");
  }
  if (spec.network !== "none") {
    invalid("network policy must be none");
  }

  validateEnvironment(spec.environment);
  validateLabels(spec.labels, "labels");
}

export function validateContainerExec(options: ContainerExecOptions): void {
  if (options.command.length === 0 || options.command.length > 256) {
    invalid("exec command must contain between 1 and 256 arguments");
  }
  let commandBytes = 0;
  for (const argument of options.command) {
    if (typeof argument !== "string" || argument.length === 0 || argument.includes("\0")) {
      invalid("exec command contains an invalid argument");
    }
    commandBytes += Buffer.byteLength(argument, "utf8");
  }
  if (commandBytes > 65_536) {
    invalid("exec command exceeds the maximum size");
  }
  if (!CONTAINER_USER_PATTERN.test(options.user)) {
    invalid("exec user must be a numeric non-root uid:gid");
  }
  const [, uid, gid] = CONTAINER_USER_PATTERN.exec(options.user) ?? [];
  if (uid === "0" || gid === "0") {
    invalid("exec user must not be root");
  }
  if (
    options.workingDir !== undefined &&
    (!isAbsolute(options.workingDir) || options.workingDir.includes("\0"))
  ) {
    invalid("exec workingDir must be an absolute path without NUL bytes");
  }
  if (options.environment) {
    validateEnvironment(options.environment);
  }
  if (
    !Number.isFinite(options.timeoutMs) ||
    options.timeoutMs < 100 ||
    options.timeoutMs > 3_600_000
  ) {
    invalid("exec timeoutMs must be between 100 and 3600000");
  }
}

export function validateManagedContainer(
  state: RuntimeContainerState,
  expectedJobId: string,
): void {
  if (state.labels["kairo.managed"] !== "true") {
    throw new RuntimeError("CONTAINER_LOST", "Container is not managed by Kairo");
  }
  if (state.labels["kairo.jobId"] !== expectedJobId) {
    throw new RuntimeError("CONTAINER_LOST", "Container belongs to a different job");
  }
}
