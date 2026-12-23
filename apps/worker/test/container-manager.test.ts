import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ContainerExit, ContainerManager } from "../src/container-manager.ts";
import { harnessFiles, readHarnessEvents } from "../src/harness.ts";
import { readFile } from "node:fs/promises";
import type { ContainerSpec } from "../src/runtime/types.ts";
import { WorkspaceManager } from "../src/workspace.ts";
import { assignment, FakeRuntime, IDS, silentLogger, waitFor } from "./support.ts";

const managerConfig = {
  cpuCores: 1,
  memoryBytes: 536_870_912,
  pidsLimit: 128,
  timeoutMs: 5_000,
  stopGraceMs: 50,
  pollIntervalMs: 10,
  outputTailBytes: 4_096,
  runtimeImage: "kairo-harness:test",
  allowedRuntimeImages: ["kairo-harness:test", "kairo-harness-coding:local"],
  containerCommand: ["sleep", "60"],
  containerEnvironment: {},
  containerUser: { uid: 20_001, gid: 20_001 },
  network: "none" as const,
  credentialInjection: false,
};

function specFor(jobId: string, workspacePath: string, attempt: number): ContainerSpec {
  return {
    jobId,
    organizationId: IDS.organization,
    executionId: IDS.execution,
    agentId: IDS.agent,
    workerId: IDS.worker,
    image: managerConfig.runtimeImage,
    command: managerConfig.containerCommand,
    environment: {},
    user: "20001:20001",
    workspace: {
      hostPath: workspacePath,
      containerPath: "/workspace",
      readOnly: false,
    },
    resources: {
      cpuCores: managerConfig.cpuCores,
      memoryBytes: managerConfig.memoryBytes,
      pidsLimit: managerConfig.pidsLimit,
      tmpfsBytes: 67_108_864,
      timeoutMs: managerConfig.timeoutMs,
    },
    network: "none",
    labels: {
      "kairo.managed": "true",
      "kairo.schemaVersion": "1.0.0",
      "kairo.jobId": jobId,
      "kairo.executionId": IDS.execution,
      "kairo.organizationId": IDS.organization,
      "kairo.agentId": IDS.agent,
      "kairo.workerId": IDS.worker,
      "kairo.attempt": String(attempt),
    },
  };
}

describe("ContainerManager", () => {
  let base: string;
  let workspace: WorkspaceManager;
  let runtime: FakeRuntime;
  let exits: ContainerExit[];
  let manager: ContainerManager;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "kairo-worker-test-"));
    workspace = new WorkspaceManager({
      root: join(base, "workspaces"),
      containerUser: { uid: 20_001, gid: 20_001 },
    });
    await workspace.initialize();
    runtime = new FakeRuntime();
    exits = [];
    manager = new ContainerManager({
      backend: runtime,
      workspace,
      config: managerConfig,
      logger: silentLogger,
      onExit: (exit) => exits.push(exit),
    });
  });

  afterEach(async () => {
    await manager.close();
    await rm(base, { recursive: true, force: true });
  });

  it("creates and starts a hardened execution container", async () => {
    const result = await manager.ensure(assignment(), IDS.worker, { allowCreate: true });

    expect(result.kind).toBe("running");
    expect(runtime.createCalls).toHaveLength(1);
    const spec = runtime.createCalls[0];
    expect(spec?.user).toBe("20001:20001");
    expect(spec?.network).toBe("none");
    expect(spec?.labels["kairo.jobId"]).toBe(IDS.job);
    expect(spec?.workspace.hostPath).toContain(base);
    expect(runtime.startCalls).toHaveLength(1);
    expect((await stat(spec?.workspace.hostPath ?? "")).isDirectory()).toBe(true);
  });

  it("adopts an existing running container without creating another", async () => {
    const path = await workspace.create(IDS.job, 1);
    const id = runtime.installContainer(specFor(IDS.job, path, 1));

    const result = await manager.ensure(assignment({ status: "running" }), IDS.worker, {
      allowCreate: false,
    });

    expect(result.kind).toBe("running");
    if (result.kind === "running") {
      expect(result.adopted).toBe(true);
      expect(result.state.id).toBe(id);
    }
    expect(runtime.createCalls).toHaveLength(0);
  });

  it("refuses to recreate a running execution whose container is gone", async () => {
    await expect(
      manager.ensure(assignment({ status: "running" }), IDS.worker, {
        allowCreate: false,
      }),
    ).rejects.toMatchObject({ code: "CONTAINER_LOST" });
  });

  it("captures output and reports a natural exit", async () => {
    runtime.logsValue = {
      stdout: "done\n",
      stderr: "",
      truncated: false,
      bytes: 5,
    };
    const result = await manager.ensure(assignment(), IDS.worker, { allowCreate: true });
    const containerId = runtime.startCalls[0] ?? "";
    runtime.exit(containerId, 0);

    await waitFor(() => exits.length === 1);

    expect(result.kind).toBe("running");
    expect(exits[0]?.state.exitCode).toBe(0);
    expect(exits[0]?.logs.stdout).toBe("done\n");
    expect(exits[0]?.reason).toBe("exited");
    expect(runtime.removeCalls).toContain(containerId);
    expect(runtime.containers.has(containerId)).toBe(false);
  });

  it("stops and cleans up a container without emitting an exit on cancellation", async () => {
    const result = await manager.ensure(assignment(), IDS.worker, { allowCreate: true });
    const workspacePath = result.kind === "running" ? result.workspacePath : "";
    const containerId = runtime.startCalls[0] ?? "";

    const exit = await manager.stop(IDS.job, "cancelled", IDS.worker, { emit: false });

    expect(exit?.reason).toBe("cancelled");
    expect(runtime.stopCalls).toContain(containerId);
    expect(runtime.containers.has(containerId)).toBe(false);
    await expect(stat(workspacePath)).rejects.toThrow();
    expect(exits).toHaveLength(0);
  });

  it("enforces the execution timeout", async () => {
    manager = new ContainerManager({
      backend: runtime,
      workspace,
      config: { ...managerConfig, timeoutMs: 80 },
      logger: silentLogger,
      onExit: (exit) => exits.push(exit),
    });
    await manager.ensure(assignment(), IDS.worker, { allowCreate: true });

    await waitFor(() => exits.length === 1);

    expect(exits[0]?.reason).toBe("timeout");
    expect(exits[0]?.timedOut).toBe(true);
  });

  it("writes generation interrupt commands into the durable command file", async () => {
    const result = await manager.ensure(assignment(), IDS.worker, { allowCreate: true });
    expect(result.kind).toBe("running");
    if (result.kind !== "running") {
      return;
    }
    const delivered = await manager.interruptGeneration(IDS.job, {
      commandId: "interrupt:test",
      requestedAt: "2026-01-02T00:00:00.000Z",
      reason: "esc",
    });
    expect(delivered).toBe(true);
    const commands = await readFile(harnessFiles(result.workspacePath).hostCommands, "utf8");
    expect(commands).toContain('"type":"generation.interrupt"');
    expect(commands).toContain('"reason":"esc"');
  });

  it("retains read events until the control plane acknowledges them", async () => {
    const delivered: Array<{ jobId: string; eventId: string }> = [];
    manager = new ContainerManager({
      backend: runtime,
      workspace,
      config: managerConfig,
      logger: silentLogger,
      onExit: (exit) => exits.push(exit),
      onEvent: (jobId, event) => delivered.push({ jobId, eventId: event.eventId }),
    });
    const result = await manager.ensure(assignment(), IDS.worker, { allowCreate: true });
    const workspacePath = result.kind === "running" ? result.workspacePath : "";
    const files = harnessFiles(workspacePath);
    const eventId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const event = {
      eventId,
      type: "execution.started",
      schemaVersion: "1.0.0",
      occurredAt: new Date().toISOString(),
      correlationId: IDS.execution,
      source: { component: "kairo-harness", instanceId: IDS.execution },
      payload: { jobId: IDS.job },
    };

    await writeFile(files.hostEvents, `${JSON.stringify(event)}\n${JSON.stringify(event)}\n`);
    await waitFor(() => delivered.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(delivered).toEqual([{ jobId: IDS.job, eventId }]);

    manager.acknowledgeEvent(IDS.job, eventId);
    const secondEvent = {
      ...event,
      eventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    };
    await writeFile(files.hostEvents, `${JSON.stringify(secondEvent)}\n`, { flag: "a" });

    await waitFor(() => delivered.length === 2);
    expect(delivered[1]?.eventId).toBe(secondEvent.eventId);
  });

  it("removes containers and workspaces that are no longer assigned", async () => {
    await manager.ensure(assignment(), IDS.worker, { allowCreate: true });
    const second = assignment({
      jobId: IDS.otherJob,
      executionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      leaseId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    await manager.ensure(second, IDS.worker, { allowCreate: true });
    expect(runtime.containers.size).toBe(2);

    const removed = await manager.cleanupOrphans(new Set([IDS.job]), IDS.worker);

    expect(removed).toBeGreaterThan(0);
    expect(runtime.containers.size).toBe(1);
  });

  it("removes the container and workspace when launch fails", async () => {
    runtime.startError = new Error("start failed");

    await expect(manager.ensure(assignment(), IDS.worker, { allowCreate: true })).rejects.toThrow(
      "start failed",
    );

    const containerId = runtime.startCalls[0] ?? "";
    expect(runtime.removeCalls).toContain(containerId);
    expect(runtime.containers.has(containerId)).toBe(false);
    await expect(stat(runtime.createCalls[0]?.workspace.hostPath ?? "")).rejects.toThrow();
  });

  it("replaces a stale container from a previous execution attempt", async () => {
    const path = await workspace.create(IDS.job, 0);
    const staleId = runtime.installContainer(specFor(IDS.job, path, 0));

    const result = await manager.ensure(assignment({ attempt: 1 }), IDS.worker, {
      allowCreate: true,
    });

    expect(result.kind).toBe("running");
    expect(runtime.removeCalls).toContain(staleId);
    expect(runtime.createCalls).toHaveLength(1);
  });
});
