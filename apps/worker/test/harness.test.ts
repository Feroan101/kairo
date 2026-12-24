import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendHarnessCommand,
  harnessCommand,
  harnessEnvironment,
  harnessFiles,
  prepareHarnessExecution,
  readHarnessEvents,
  readHarnessResult,
} from "../src/harness.ts";
import { assignment, IDS } from "./support.ts";

const event = (eventId: string) => ({
  eventId,
  type: "execution.started",
  schemaVersion: "1.0.0",
  occurredAt: new Date().toISOString(),
  correlationId: IDS.execution,
  source: { component: "kairo-harness", instanceId: IDS.execution },
  payload: { jobId: IDS.job },
});

describe("worker harness integration", () => {
  let workspacePath: string;

  beforeEach(async () => {
    workspacePath = await import("node:fs/promises").then(({ mkdtemp }) =>
      mkdtemp(join(tmpdir(), "kairo-harness-test-")),
    );
  });

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true });
  });

  it("writes versioned input and builds the harness command", async () => {
    const job = assignment();
    const files = await prepareHarnessExecution({
      workspacePath,
      assignment: job,
      containerUser: { uid: 20_001, gid: 20_001 },
    });

    const input = JSON.parse(await readFile(files.hostInput, "utf8")) as Record<string, unknown>;
    expect(input).toMatchObject({
      schemaVersion: "1.0.0",
      jobId: IDS.job,
      executionId: IDS.execution,
      task: "test task",
      execution: job.execution,
    });
    expect(harnessCommand(["python", "-m", "kairo_harness"], files, job)).toEqual([
      "python",
      "-m",
      "kairo_harness",
      "--input",
      "/workspace/.kairo/execution.json",
      "--events-file",
      "/workspace/.kairo/events.jsonl",
      "--commands-file",
      "/kairo-control/commands.jsonl",
      "--result-file",
      "/workspace/.kairo/result.json",
      "--interrupt-grace-seconds",
      "2",
    ]);
    expect(files.hostCommands.startsWith(`${workspacePath}/`)).toBe(false);
    expect(files.hostControlDirectory).toBe(`${workspacePath}.control`);
  });

  it("appends durable generation interrupt commands", async () => {
    const job = assignment({
      generationInterruptRequestedAt: "2026-01-02T00:00:00.000Z",
      generationInterruptReason: "esc",
    });
    const files = await prepareHarnessExecution({
      workspacePath,
      assignment: job,
      containerUser: { uid: 20_001, gid: 20_001 },
    });

    const command = {
      schemaVersion: "1.0.0" as const,
      commandId: "interrupt:1",
      type: "generation.interrupt" as const,
      jobId: IDS.job,
      executionId: IDS.execution,
      requestedAt: "2026-01-02T00:00:01.000Z",
      reason: "esc",
    };
    await appendHarnessCommand(files.hostCommands, command);
    const lines = (await readFile(files.hostCommands, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "generation.interrupt",
      requestedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(JSON.parse(lines[1] ?? "{}")).toEqual(command);
  });

  it("maps provider credentials only when injection is enabled", () => {
    expect(
      harnessEnvironment({ provider: "openai", apiKey: "sk-test", baseUrl: "https://api" }, false),
    ).toEqual({});
    expect(
      harnessEnvironment({ provider: "openai", apiKey: "sk-test", baseUrl: "https://api" }, true),
    ).toEqual({
      OPENAI_API_KEY: "sk-test",
      KAIRO_OPENAI_BASE_URL: "https://api",
    });
    expect(harnessEnvironment({ provider: "ollama", baseUrl: "http://ollama" }, true)).toEqual({
      KAIRO_OLLAMA_BASE_URL: "http://ollama",
    });
  });

  it("reads complete event lines across partial writes", async () => {
    const files = harnessFiles(workspacePath);
    const first = event("11111111-1111-4111-8111-111111111111");
    const second = event("22222222-2222-4222-8222-222222222222");
    const payload = `${JSON.stringify(first)}\n${JSON.stringify(second)}`;

    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostDirectory, { recursive: true }),
    );
    await writeFile(files.hostEvents, payload.slice(0, payload.length - 20));
    const initial = await readHarnessEvents(files.hostEvents, 0);
    expect(initial.events).toHaveLength(1);
    expect(initial.events[0]?.event.eventId).toBe(first.eventId);
    expect(initial.offset).toBeGreaterThan(0);

    await writeFile(files.hostEvents, payload);
    const rest = await readHarnessEvents(files.hostEvents, initial.offset);
    expect(rest.events).toHaveLength(1);
    expect(rest.events[0]?.event.eventId).toBe(second.eventId);
    expect(rest.invalid).toBe(0);
    expect(rest.events[0]?.endOffset).toBe(Buffer.byteLength(payload));
  });

  it("reads a terminal harness result", async () => {
    const files = harnessFiles(workspacePath);
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostDirectory, { recursive: true }),
    );
    await writeFile(
      files.hostResult,
      JSON.stringify({
        schemaVersion: "1.0.0",
        executionId: IDS.execution,
        status: "completed",
        output: "done",
        error: null,
      }),
    );

    await expect(readHarnessResult(files.hostResult)).resolves.toMatchObject({
      status: "completed",
      output: "done",
    });
  });
});
