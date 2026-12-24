import {
  appendFile,
  chown,
  type FileHandle,
  mkdir,
  open,
  readFile,
  writeFile,
} from "node:fs/promises";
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

const HARNESS_DIRECTORY = ".kairo";
const INPUT_FILE = "execution.json";
const EVENTS_FILE = "events.jsonl";
const COMMANDS_FILE = "commands.jsonl";
const RESULT_FILE = "result.json";

export const DEFAULT_GENERATION_INTERRUPT_GRACE_SECONDS = 2;

export const CONTROL_CONTAINER_DIRECTORY = "/kairo-control";

export interface HarnessFiles {
  hostDirectory: string;
  hostInput: string;
  hostEvents: string;
  hostControlDirectory: string;
  hostCommands: string;
  hostResult: string;
  containerInput: string;
  containerEvents: string;
  containerCommands: string;
  containerResult: string;
}

export function harnessFiles(workspacePath: string): HarnessFiles {
  const hostDirectory = join(workspacePath, HARNESS_DIRECTORY);
  const hostControlDirectory = `${workspacePath}.control`;
  return {
    hostDirectory,
    hostInput: join(hostDirectory, INPUT_FILE),
    hostEvents: join(hostDirectory, EVENTS_FILE),
    hostControlDirectory,
    hostCommands: join(hostControlDirectory, COMMANDS_FILE),
    hostResult: join(hostDirectory, RESULT_FILE),
    containerInput: `/workspace/${HARNESS_DIRECTORY}/${INPUT_FILE}`,
    containerEvents: `/workspace/${HARNESS_DIRECTORY}/${EVENTS_FILE}`,
    containerCommands: `${CONTROL_CONTAINER_DIRECTORY}/${COMMANDS_FILE}`,
    containerResult: `/workspace/${HARNESS_DIRECTORY}/${RESULT_FILE}`,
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
  await mkdir(files.hostDirectory, { recursive: true, mode: 0o700 });
  await chownIfRoot(files.hostDirectory, input.containerUser);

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
  await writeFile(files.hostInput, `${JSON.stringify(executionInput, null, 2)}\n`, {
    mode: 0o600,
  });
  await chownIfRoot(files.hostInput, input.containerUser);
  await mkdir(files.hostControlDirectory, { recursive: true, mode: 0o700 });
  await writeFile(files.hostCommands, "", { mode: 0o600 });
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
  if (!Value.Check(HarnessGenerationInterruptCommandSchema, command)) {
    throw new RuntimeError("HARNESS_COMMAND_INVALID", "Invalid harness command");
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, `${JSON.stringify(command)}\n`, { mode: 0o600 });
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

export async function readHarnessEvents(
  path: string,
  offset: number,
): Promise<HarnessEventReadResult> {
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { events: [], offset, invalid: 0 };
    }
    throw error;
  }

  try {
    const info = await handle.stat();
    let start = offset;
    if (info.size < offset) {
      start = 0;
    }
    if (info.size === start) {
      return { events: [], offset: start, invalid: 0 };
    }

    const length = info.size - start;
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
      try {
        const parsed: unknown = JSON.parse(line);
        if (Value.Check(HarnessEventEnvelopeSchema, parsed)) {
          events.push({ event: parsed, endOffset });
        } else {
          invalid += 1;
        }
      } catch {
        invalid += 1;
      }
    }

    let consumed = completeEnd;
    const trailing = region.subarray(completeEnd).toString("utf8").trim();
    if (trailing) {
      try {
        const parsed: unknown = JSON.parse(trailing);
        if (Value.Check(HarnessEventEnvelopeSchema, parsed)) {
          events.push({ event: parsed, endOffset: start + bytesRead });
          consumed = bytesRead;
        }
      } catch {
        // The writer may still be appending this line; retry on the next poll.
      }
    }

    return { events, offset: start + consumed, invalid };
  } finally {
    await handle.close();
  }
}

export async function readHarnessResult(path: string): Promise<HarnessExecutionResult | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Value.Check(HarnessExecutionResultSchema, parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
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
