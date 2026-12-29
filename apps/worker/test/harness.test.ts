import { chmod, lstat, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendHarnessCommand,
  type HarnessIdentity,
  harnessCommand,
  harnessEnvironment,
  harnessEnvironments,
  harnessFiles,
  prepareHarnessExecution,
  readHarnessEvents,
  readHarnessResult,
} from "../src/harness.ts";
import { assignment, IDS } from "./support.ts";

const identity: HarnessIdentity = {
  jobId: IDS.job,
  executionId: IDS.execution,
  organizationId: IDS.organization,
  attempt: 1,
};

const event = (eventId: string, payload: Record<string, unknown> = {}) => ({
  eventId,
  type: "execution.started",
  schemaVersion: "1.0.0",
  occurredAt: new Date().toISOString(),
  correlationId: IDS.execution,
  source: { component: "kairo-harness", instanceId: IDS.execution },
  payload: { ...identity, ...payload },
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
      "/kairo-control/execution.json",
      "--events-file",
      "/kairo-output/events.jsonl",
      "--commands-file",
      "/kairo-control/commands.jsonl",
      "--result-file",
      "/kairo-output/result.json",
      "--interrupt-grace-seconds",
      "2",
    ]);
    expect(files.hostCommands.startsWith(`${workspacePath}/`)).toBe(false);
    expect(files.hostEvents.startsWith(`${workspacePath}/`)).toBe(false);
    expect(files.hostResult.startsWith(`${workspacePath}/`)).toBe(false);
    expect(files.hostControlDirectory).toBe(`${workspacePath}.control`);
    expect(files.hostOutputDirectory).toBe(`${workspacePath}.control-out`);
    expect((await lstat(files.hostControlDirectory)).mode & 0o077).toBe(0);
    expect((await lstat(files.hostOutputDirectory)).mode & 0o077).toBe(0);
    expect((await lstat(files.hostInput)).mode & 0o077).toBe(0);
    expect((await lstat(files.hostEvents)).mode & 0o077).toBe(0);
    expect((await lstat(files.hostResult)).mode & 0o077).toBe(0);
    expect((await lstat(files.hostCommands)).mode & 0o077).toBe(0);
    await expect(lstat(`${workspacePath}/.kairo`)).rejects.toMatchObject({ code: "ENOENT" });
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

  it("scopes credentials by provider connection for same-provider fallbacks", () => {
    const primaryConnectionId = "11111111-1111-4111-8111-111111111111";
    const fallbackConnectionId = "22222222-2222-4222-8222-222222222222";
    expect(
      harnessEnvironments(
        [
          {
            provider: "openai",
            providerConnectionId: primaryConnectionId,
            apiKey: "sk-primary",
            baseUrl: "https://primary",
          },
          {
            provider: "openai",
            providerConnectionId: fallbackConnectionId,
            apiKey: "sk-fallback",
            baseUrl: "https://fallback",
          },
        ],
        true,
      ),
    ).toEqual({
      OPENAI_API_KEY: "sk-primary",
      KAIRO_OPENAI_BASE_URL: "https://primary",
      KAIRO_PROVIDER_11111111111141118111111111111111_API_KEY: "sk-primary",
      KAIRO_PROVIDER_11111111111141118111111111111111_BASE_URL: "https://primary",
      KAIRO_PROVIDER_22222222222242228222222222222222_API_KEY: "sk-fallback",
      KAIRO_PROVIDER_22222222222242228222222222222222_BASE_URL: "https://fallback",
    });
  });

  it("reads complete event lines across partial writes", async () => {
    const files = harnessFiles(workspacePath);
    const first = event("11111111-1111-4111-8111-111111111111");
    const second = event("22222222-2222-4222-8222-222222222222");
    const payload = `${JSON.stringify(first)}\n${JSON.stringify(second)}`;

    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostOutputDirectory, { recursive: true, mode: 0o700 }),
    );
    await writeFile(files.hostEvents, payload.slice(0, payload.length - 20), { mode: 0o600 });
    const initial = await readHarnessEvents(files.hostEvents, 0);
    expect(initial.events).toHaveLength(1);
    expect(initial.events[0]?.event.eventId).toBe(first.eventId);
    expect(initial.offset).toBeGreaterThan(0);

    await writeFile(files.hostEvents, payload, { mode: 0o600 });
    const rest = await readHarnessEvents(files.hostEvents, initial.offset);
    expect(rest.events).toHaveLength(1);
    expect(rest.events[0]?.event.eventId).toBe(second.eventId);
    expect(rest.invalid).toBe(0);
    expect(rest.events[0]?.endOffset).toBe(Buffer.byteLength(payload));
  });

  it("reads a terminal harness result", async () => {
    const files = harnessFiles(workspacePath);
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostOutputDirectory, { recursive: true, mode: 0o700 }),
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
      { mode: 0o600 },
    );

    await expect(readHarnessResult(files.hostResult, IDS.execution)).resolves.toMatchObject({
      status: "completed",
      output: "done",
    });
    await expect(readHarnessResult(files.hostResult, IDS.otherJob)).resolves.toBeUndefined();
  });

  it("rejects forged harness events and results", async () => {
    const files = harnessFiles(workspacePath);
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostOutputDirectory, { recursive: true, mode: 0o700 }),
    );
    const forged = [
      JSON.stringify(event("11111111-1111-4111-8111-111111111111", { jobId: IDS.otherJob })),
      JSON.stringify(event("22222222-2222-4222-8222-222222222222", { attempt: 99 })),
      JSON.stringify(
        event("33333333-3333-4333-8333-333333333333", { organizationId: IDS.otherJob }),
      ),
      JSON.stringify({
        ...event("44444444-4444-4444-8444-444444444444"),
        source: { component: "agent-script", instanceId: IDS.execution },
      }),
      JSON.stringify(event("55555555-5555-4555-8555-555555555555")),
      JSON.stringify(event("66666666-6666-4666-8666-666666666666", { executionId: IDS.otherJob })),
    ].join("\n");
    await writeFile(files.hostEvents, `${forged}\n`, { mode: 0o600 });

    const batch = await readHarnessEvents(files.hostEvents, 0, identity);
    expect(batch.events).toHaveLength(1);
    expect(batch.events[0]?.event.eventId).toBe("55555555-5555-4555-8555-555555555555");
    expect(batch.invalid).toBe(5);
  });

  it("rejects symlinks and permissive permissions on trusted harness channels", async () => {
    const files = harnessFiles(workspacePath);
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostOutputDirectory, { recursive: true, mode: 0o700 }),
    );
    await writeFile(
      files.hostEvents,
      `${JSON.stringify(event("11111111-1111-4111-8111-111111111111"))}\n`,
      { mode: 0o600 },
    );
    await chmod(files.hostEvents, 0o644);
    await expect(readHarnessEvents(files.hostEvents, 0)).rejects.toThrow(/permissive/);
    await chmod(files.hostEvents, 0o600);

    await symlink(files.hostEvents, `${files.hostOutputDirectory}/link.jsonl`);
    await expect(readHarnessEvents(`${files.hostOutputDirectory}/link.jsonl`, 0)).rejects.toThrow(
      /symlink/,
    );
  });

  it("rejects malformed and wrong-identity interrupt commands", async () => {
    const files = harnessFiles(workspacePath);
    await import("node:fs/promises").then(({ mkdir }) =>
      mkdir(files.hostControlDirectory, { recursive: true, mode: 0o700 }),
    );
    const base = {
      schemaVersion: "1.0.0" as const,
      commandId: "interrupt:1",
      type: "generation.interrupt" as const,
      jobId: IDS.job,
      executionId: IDS.execution,
      requestedAt: "2026-01-02T00:00:01.000Z",
      reason: null,
    };
    await expect(
      appendHarnessCommand(files.hostCommands, { ...base, reason: "x", extra: "forged" } as never),
    ).rejects.toThrow(/Invalid harness command/);
    await expect(
      appendHarnessCommand(files.hostCommands, {
        ...base,
        requestedAt: "not-a-timestamp",
      } as never),
    ).rejects.toThrow(/Invalid harness command/);
    await appendHarnessCommand(files.hostCommands, base);
    await expect(readFile(files.hostCommands, "utf8")).resolves.toContain("interrupt:1");
  });
});
