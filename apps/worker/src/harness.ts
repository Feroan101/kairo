import { constants, type Stats } from "node:fs";
import { chmod, chown, type FileHandle, lstat, mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  HARNESS_EXECUTION_SCHEMA_VERSION,
  type HarnessEventEnvelope,
  HarnessEventEnvelopeSchema,
  type HarnessExecutionInput,
  type HarnessExecutionResult,
  HarnessExecutionResultSchema,
  type HarnessGenerationInterruptCommand,
  HarnessGenerationInterruptCommandSchema,
  type HarnessProviderCredential,
  type WorkerJobAssignment,
} from "@kairo/contracts";
import { Value } from "@sinclair/typebox/value";
import type { ContainerUser } from "./config.ts";
import { errorMessage, RuntimeError } from "./runtime/errors.ts";

const INPUT_FILE = "execution.json";
const EVENTS_FILE = "events.jsonl";
const COMMANDS_FILE = "commands.jsonl";
const RESULT_FILE = "result.json";
const EXEC_SOCKET_FILE = "exec.sock";
const MAX_EVENT_READ_BYTES = 4 * 1024 * 1024;
const MAX_RESULT_BYTES = 4 * 1024 * 1024;

export const DEFAULT_GENERATION_INTERRUPT_GRACE_SECONDS = 2;

export const CONTROL_CONTAINER_DIRECTORY = "/kairo-control";
export const OUTPUT_CONTAINER_DIRECTORY = "/kairo-output";
export const IPC_CONTAINER_DIRECTORY = "/kairo-ipc";
export const HARNESS_EXEC_SOCKET_ENV = "KAIRO_EXEC_SOCKET";

export interface HarnessFiles {
  hostControlDirectory: string;
  hostInput: string;
  hostCommands: string;
  hostOutputDirectory: string;
  hostEvents: string;
  hostResult: string;
  hostIpcDirectory: string;
  hostSocket: string;
  containerInput: string;
  containerEvents: string;
  containerCommands: string;
  containerResult: string;
  containerSocket: string;
}

export interface HarnessIdentity {
  jobId: string;
  executionId: string;
  organizationId: string;
  attempt: number;
}

export interface HarnessEventRecord {
  event: HarnessEventEnvelope;
  endOffset: number;
}

export interface HarnessEventReadResult {
  events: HarnessEventRecord[];
  offset: number;
  invalid: number;
}

export function harnessFiles(workspacePath: string): HarnessFiles {
  const hostControlDirectory = `${workspacePath}.control`;
  const hostOutputDirectory = `${workspacePath}.control-out`;
  const hostIpcDirectory = `${workspacePath}.ipc`;
  return {
    hostControlDirectory,
    hostInput: join(hostControlDirectory, INPUT_FILE),
    hostCommands: join(hostControlDirectory, COMMANDS_FILE),
    hostOutputDirectory,
    hostEvents: join(hostOutputDirectory, EVENTS_FILE),
    hostResult: join(hostOutputDirectory, RESULT_FILE),
    hostIpcDirectory,
    hostSocket: join(hostIpcDirectory, EXEC_SOCKET_FILE),
    containerInput: `${CONTROL_CONTAINER_DIRECTORY}/${INPUT_FILE}`,
    containerEvents: `${OUTPUT_CONTAINER_DIRECTORY}/${EVENTS_FILE}`,
    containerCommands: `${CONTROL_CONTAINER_DIRECTORY}/${COMMANDS_FILE}`,
    containerResult: `${OUTPUT_CONTAINER_DIRECTORY}/${RESULT_FILE}`,
    containerSocket: `${IPC_CONTAINER_DIRECTORY}/${EXEC_SOCKET_FILE}`,
  };
}

export async function prepareHarnessExecution(input: {
  workspacePath: string;
  assignment: WorkerJobAssignment;
  containerUser: ContainerUser;
}): Promise<HarnessFiles> {
  const { assignment } = input;
  if (!assignment.execution) {
    throw new RuntimeError(
      "HARNESS_CONFIGURATION_ERROR",
      "Job assignment is missing normalized harness execution settings",
    );
  }

  const files = harnessFiles(input.workspacePath);
  await ensurePrivateDirectory(files.hostControlDirectory, input.containerUser);
  await ensurePrivateDirectory(files.hostOutputDirectory, input.containerUser);
  await ensurePrivateDirectory(files.hostIpcDirectory, input.containerUser);

  const executionInput: HarnessExecutionInput = {
    schemaVersion: HARNESS_EXECUTION_SCHEMA_VERSION,
    jobId: assignment.jobId,
    organizationId: assignment.organizationId,
    executionId: assignment.executionId,
    agentId: assignment.agentId,
    attempt: assignment.attempt,
    correlationId: assignment.correlationId,
    task: assignment.task,
    execution: assignment.execution,
  };
  await writeTrustedFile(
    files.hostInput,
    `${JSON.stringify(executionInput, null, 2)}\n`,
    input.containerUser,
  );
  await writeTrustedFile(files.hostCommands, "", input.containerUser);
  await writeTrustedFile(files.hostEvents, "", input.containerUser);
  await writeTrustedFile(files.hostResult, "", input.containerUser);

  if (assignment.generationInterruptRequestedAt) {
    await appendHarnessCommand(files.hostCommands, {
      schemaVersion: HARNESS_EXECUTION_SCHEMA_VERSION,
      commandId: `interrupt:${assignment.jobId}:${assignment.generationInterruptRequestedAt}`,
      type: "generation.interrupt",
      jobId: assignment.jobId,
      executionId: assignment.executionId,
      requestedAt: assignment.generationInterruptRequestedAt,
      reason: assignment.generationInterruptReason ?? null,
    });
  }
  return files;
}

export function harnessCommand(
  baseCommand: readonly string[],
  files: HarnessFiles,
  input: WorkerJobAssignment,
): string[] {
  const graceSeconds =
    input.execution?.policy.generationInterruptGraceSeconds ??
    DEFAULT_GENERATION_INTERRUPT_GRACE_SECONDS;
  const command = [
    ...baseCommand,
    "--input",
    files.containerInput,
    "--events-file",
    files.containerEvents,
    "--commands-file",
    files.containerCommands,
    "--result-file",
    files.containerResult,
    "--interrupt-grace-seconds",
    String(graceSeconds),
  ];
  if (input.execution?.model.streamResponses) {
    command.push("--stream");
  }
  return command;
}

const API_KEY_ENV: Record<HarnessProviderCredential["provider"], string> = {
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  ollama: "",
  openai: "OPENAI_API_KEY",
};

const BASE_URL_ENV: Record<HarnessProviderCredential["provider"], string> = {
  anthropic: "KAIRO_ANTHROPIC_BASE_URL",
  gemini: "KAIRO_GEMINI_BASE_URL",
  ollama: "KAIRO_OLLAMA_BASE_URL",
  openai: "KAIRO_OPENAI_BASE_URL",
};

export function harnessEnvironment(
  credential: HarnessProviderCredential | null | undefined,
  enabled: boolean,
): Record<string, string> {
  if (!enabled || !credential) {
    return {};
  }
  return harnessEnvironments([credential], enabled);
}

export function harnessEnvironments(
  credentials: readonly HarnessProviderCredential[] | null | undefined,
  enabled: boolean,
): Record<string, string> {
  if (!enabled || !credentials || credentials.length === 0) {
    return {};
  }
  const environment: Record<string, string> = {};
  for (const credential of credentials) {
    const connectionSuffix = credential.providerConnectionId
      ? credential.providerConnectionId.replace(/-/g, "").toUpperCase()
      : undefined;
    if (connectionSuffix) {
      if (credential.apiKey) {
        environment[`KAIRO_PROVIDER_${connectionSuffix}_API_KEY`] = credential.apiKey;
      }
      if (credential.baseUrl) {
        environment[`KAIRO_PROVIDER_${connectionSuffix}_BASE_URL`] = credential.baseUrl;
      }
    }
    if (credential.apiKey) {
      const apiKeyVariable = API_KEY_ENV[credential.provider];
      if (!apiKeyVariable) {
        throw new RuntimeError(
          "HARNESS_PROVIDER_NOT_CONFIGURED",
          `Provider ${credential.provider} does not accept an API key`,
        );
      }
      if (environment[apiKeyVariable] === undefined) {
        environment[apiKeyVariable] = credential.apiKey;
      }
    }
    if (credential.baseUrl) {
      const baseUrlVariable = BASE_URL_ENV[credential.provider];
      if (environment[baseUrlVariable] === undefined) {
        environment[baseUrlVariable] = credential.baseUrl;
      }
    }
  }
  return environment;
}

export async function appendHarnessCommand(
  path: string,
  command: HarnessGenerationInterruptCommand,
): Promise<void> {
  if (
    !Value.Check(HarnessGenerationInterruptCommandSchema, command) ||
    !Number.isFinite(Date.parse(command.requestedAt))
  ) {
    throw new RuntimeError("HARNESS_COMMAND_INVALID", "Invalid harness command");
  }
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await assertTrustedHarnessPath(directory, "directory");

  let handle: FileHandle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw untrusted("Harness command file must not be a symlink");
    }
    throw error;
  }
  try {
    await handle.chmod(0o600);
    await handle.writeFile(`${JSON.stringify(command)}\n`, "utf8");
  } finally {
    await handle.close();
  }
}

export function matchesHarnessIdentity(
  event: HarnessEventEnvelope,
  expected?: HarnessIdentity,
): boolean {
  if (!expected) {
    return true;
  }
  if (event.source.component !== "kairo-harness") {
    return false;
  }
  const payload = event.payload;
  if (!payload || typeof payload !== "object") {
    return false;
  }
  return (
    payload.jobId === expected.jobId &&
    payload.executionId === expected.executionId &&
    payload.organizationId === expected.organizationId &&
    payload.attempt === expected.attempt
  );
}

export async function readHarnessEvents(
  path: string,
  offset: number,
  expected?: HarnessIdentity,
): Promise<HarnessEventReadResult> {
  const handle = await openTrustedRead(path);
  if (!handle) {
    return { events: [], offset, invalid: 0 };
  }

  try {
    const info = await handle.stat();
    let start = offset;
    if (info.size < offset) {
      start = 0;
    }
    if (info.size <= start) {
      return { events: [], offset: start, invalid: 0 };
    }

    const length = Math.min(info.size - start, MAX_EVENT_READ_BYTES);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    const region = buffer.subarray(0, bytesRead);
    const lastNewline = region.lastIndexOf(0x0a);
    const completeEnd = lastNewline >= 0 ? lastNewline + 1 : 0;
    const events: HarnessEventRecord[] = [];
    let invalid = 0;
    let lineStart = 0;

    for (let index = 0; index < completeEnd; index += 1) {
      if (region[index] !== 0x0a) {
        continue;
      }
      const line = region.subarray(lineStart, index).toString("utf8").trim();
      const endOffset = start + index + 1;
      lineStart = index + 1;
      if (!line) {
        continue;
      }
      const parsed = parseEventLine(line, expected);
      if (parsed) {
        events.push({ event: parsed, endOffset });
      } else {
        invalid += 1;
      }
    }

    let consumed = completeEnd;
    if (completeEnd < bytesRead && start + bytesRead >= info.size) {
      const trailing = region.subarray(completeEnd).toString("utf8").trim();
      if (trailing) {
        try {
          const parsed: unknown = JSON.parse(trailing);
          const event = toMatchingEvent(parsed, expected);
          if (event) {
            events.push({ event, endOffset: start + bytesRead });
          } else {
            invalid += 1;
          }
          consumed = bytesRead;
        } catch {
          // Incomplete trailing write; retry on the next poll.
        }
      }
    }

    return { events, offset: start + consumed, invalid };
  } finally {
    await handle.close();
  }
}

export async function readHarnessResult(
  path: string,
  expectedExecutionId?: string,
): Promise<HarnessExecutionResult | undefined> {
  const handle = await openTrustedRead(path);
  if (!handle) {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (info.size === 0 || info.size > MAX_RESULT_BYTES) {
      return undefined;
    }
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(buffer, 0, info.size, 0);
    const raw = buffer.subarray(0, bytesRead).toString("utf8").trim();
    if (!raw) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Value.Check(HarnessExecutionResultSchema, parsed)) {
      return undefined;
    }
    if (expectedExecutionId !== undefined && parsed.executionId !== expectedExecutionId) {
      return undefined;
    }
    return parsed;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  } finally {
    await handle.close();
  }
}

export async function assertTrustedHarnessPath(
  path: string,
  kind: "file" | "directory" | "socket",
): Promise<void> {
  let info: Stats;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw untrusted("Harness channel path does not exist");
    }
    throw error;
  }
  assertTrustedStat(info, kind);
}

async function ensurePrivateDirectory(path: string, user: ContainerUser): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw untrusted("Harness channel directory is invalid");
  }
  await chmod(path, 0o700);
  await chownIfRoot(path, user);
  await assertTrustedHarnessPath(path, "directory");
}

async function writeTrustedFile(path: string, content: string, user: ContainerUser): Promise<void> {
  let handle: FileHandle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") {
      throw untrusted("Harness channel file must not be a symlink");
    }
    throw error;
  }
  try {
    await handle.chmod(0o600);
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close();
  }
  await chownIfRoot(path, user);
  await assertTrustedHarnessPath(path, "file");
}

async function openTrustedRead(path: string): Promise<FileHandle | undefined> {
  try {
    await assertTrustedHarnessPath(dirname(path), "directory");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    if (error instanceof RuntimeError && error.message.includes("does not exist")) {
      return undefined;
    }
    throw error;
  }

  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return undefined;
    }
    if (code === "ELOOP") {
      throw untrusted("Harness channel file must not be a symlink");
    }
    throw error;
  }
  try {
    assertTrustedStat(await handle.stat(), "file");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function assertTrustedStat(info: Stats, kind: "file" | "directory" | "socket"): void {
  if (info.isSymbolicLink()) {
    throw untrusted("Harness channel path must not be a symlink");
  }
  const kindMatches =
    kind === "directory" ? info.isDirectory() : kind === "socket" ? info.isSocket() : info.isFile();
  if (!kindMatches) {
    throw untrusted(`Harness channel path must be a ${kind}`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw untrusted("Harness channel permissions are too permissive; expected owner-only access");
  }
  const uid = process.getuid?.();
  if (uid !== undefined && uid !== 0 && info.uid !== uid) {
    throw untrusted("Harness channel is not owned by the worker user");
  }
}

function parseEventLine(
  line: string,
  expected?: HarnessIdentity,
): HarnessEventEnvelope | undefined {
  try {
    return toMatchingEvent(JSON.parse(line) as unknown, expected);
  } catch {
    return undefined;
  }
}

function toMatchingEvent(
  parsed: unknown,
  expected?: HarnessIdentity,
): HarnessEventEnvelope | undefined {
  if (!Value.Check(HarnessEventEnvelopeSchema, parsed)) {
    return undefined;
  }
  return matchesHarnessIdentity(parsed, expected) ? parsed : undefined;
}

function untrusted(message: string): RuntimeError {
  return new RuntimeError("HARNESS_CHANNEL_UNTRUSTED", message);
}

async function chownIfRoot(path: string, user: ContainerUser): Promise<void> {
  if (process.getuid?.() !== 0 || (user.uid === 0 && user.gid === 0)) {
    return;
  }
  try {
    await chown(path, user.uid, user.gid);
  } catch (error) {
    throw new RuntimeError(
      "WORKSPACE_PERMISSION_FAILED",
      `Failed to set harness file ownership: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}
