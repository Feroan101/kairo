import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkerAgent } from "../src/agent.ts";
import type { WorkerConfig } from "../src/config.ts";
import { ContainerManager } from "../src/container-manager.ts";
import { WorkspaceManager } from "../src/workspace.ts";
import {
  assignment,
  FakeRuntime,
  FakeTransport,
  IDS,
  message,
  registeredMessage,
  silentLogger,
  waitFor,
} from "./support.ts";

function config(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    controlPlaneUrl: "ws://127.0.0.1:3000/v1/workers/connect",
    workerToken: "test-token",
    runtime: { socketPath: "/tmp/kairo-test-docker.sock" },
    runtimeName: "docker",
    runtimeImage: "kairo-harness:test",
    allowedRuntimeImages: ["kairo-harness:test"],
    containerCommand: ["sleep", "60"],
    containerEnvironment: {},
    containerUser: { uid: 20_001, gid: 20_001 },
    workspaceRoot: "/tmp/kairo-worker-test-workspaces",
    cpuCores: 1,
    memoryBytes: 536_870_912,
    pidsLimit: 128,
    timeoutMs: 5_000,
    stopGraceMs: 50,
    pollIntervalMs: 10,
    outputTailBytes: 4_096,
    network: "none",
    toolUser: { uid: 20_002, gid: 20_001 },
    credentialInjection: false,
    maxConcurrentExecutions: 4,
    leaseRenewIntervalMs: 1_000,
    reconcileDelayMs: 10_000,
    labels: {},
    logLevel: "silent",
    ...overrides,
  };
}

describe("WorkerAgent", () => {
  let base: string;
  let workspace: WorkspaceManager;
  let runtime: FakeRuntime;
  let transport: FakeTransport;
  let agent: WorkerAgent;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "kairo-worker-agent-"));
    workspace = new WorkspaceManager({
      root: join(base, "workspaces"),
      containerUser: { uid: 20_001, gid: 20_001 },
    });
    await workspace.initialize();
    runtime = new FakeRuntime();
    transport = new FakeTransport();
  });

  afterEach(async () => {
    await agent?.stop();
    await rm(base, { recursive: true, force: true });
  });

  async function startAgent(overrides: Partial<WorkerConfig> = {}): Promise<void> {
    const workerConfig = config({ ...overrides, workspaceRoot: join(base, "workspaces") });
    let currentAgent: WorkerAgent | undefined;
    const containers = new ContainerManager({
      backend: runtime,
      workspace,
      config: workerConfig,
      logger: silentLogger,
      onExit: (exit) => currentAgent?.handleContainerExit(exit),
    });
    currentAgent = new WorkerAgent({
      config: workerConfig,
      transport,
      runtime,
      containers,
      logger: silentLogger,
    });
    agent = currentAgent;
    void currentAgent.start();
    await waitFor(() => transport.started);
    await new Promise((resolve) => setImmediate(resolve));
    transport.emit(registeredMessage());
    await waitFor(() => transport.last("worker.heartbeat") !== undefined);
  }

  async function launchClaimedJob(): Promise<void> {
    transport.emit(message("worker.job.claimed", assignment()));
    await waitFor(() => transport.last("worker.job.running") !== undefined);
  }

  it("claims available work and launches a container", async () => {
    await startAgent();
    transport.emit(
      message("worker.job.available", {
        jobId: IDS.job,
        organizationId: IDS.organization,
        executionId: IDS.execution,
        agentId: IDS.agent,
        requiredCapabilities: {},
        createdAt: new Date().toISOString(),
      }),
    );

    expect(transport.last("worker.job.claim")?.payload.jobId).toBe(IDS.job);

    await launchClaimedJob();

    expect(transport.last("worker.job.accepted")?.payload.jobId).toBe(IDS.job);
    expect(transport.last("worker.job.running")?.payload.jobId).toBe(IDS.job);
    expect(runtime.createCalls).toHaveLength(1);
    expect(runtime.startCalls).toHaveLength(1);
  });

  it("reports container exit to the control plane", async () => {
    await startAgent();
    await launchClaimedJob();
    runtime.logsValue = { stdout: "ok\n", stderr: "", truncated: false, bytes: 3 };
    runtime.exit(runtime.startCalls[0] ?? "", 0);

    await waitFor(() => transport.last("worker.job.completed") !== undefined);

    expect(transport.last("worker.job.completed")?.payload.jobId).toBe(IDS.job);
  });

  it("retains execution events until acknowledged and retries after reconnect", async () => {
    await startAgent();
    await launchClaimedJob();
    const event = {
      eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      type: "execution.started",
      schemaVersion: "1.0.0" as const,
      occurredAt: new Date().toISOString(),
      correlationId: IDS.execution,
      source: { component: "kairo-harness", instanceId: IDS.execution },
      payload: { jobId: IDS.job },
    };

    agent.handleExecutionEvent(IDS.job, event);
    agent.handleExecutionEvent(IDS.job, event);

    expect(transport.types().filter((type) => type === "worker.execution.event")).toHaveLength(1);

    transport.emitClose({ code: 1006, reason: "network unavailable", willReconnect: true });
    transport.emit(registeredMessage());

    expect(transport.types().filter((type) => type === "worker.execution.event")).toHaveLength(2);

    transport.emit(
      message("worker.execution.event.ack", {
        jobId: IDS.job,
        leaseId: IDS.lease,
        eventId: event.eventId,
      }),
    );
    transport.emitClose({ code: 1006, reason: "network unavailable", willReconnect: true });
    transport.emit(registeredMessage());
    await new Promise((resolve) => setImmediate(resolve));

    expect(transport.types().filter((type) => type === "worker.execution.event")).toHaveLength(2);
  });

  it("keeps execution events when a send fails and flushes them after reconnect", async () => {
    await startAgent();
    await launchClaimedJob();
    const event = {
      eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      type: "execution.started",
      schemaVersion: "1.0.0" as const,
      occurredAt: new Date().toISOString(),
      correlationId: IDS.execution,
      source: { component: "kairo-harness", instanceId: IDS.execution },
      payload: { jobId: IDS.job },
    };

    transport.sendEnabled = false;
    agent.handleExecutionEvent(IDS.job, event);

    expect(transport.types().filter((type) => type === "worker.execution.event")).toHaveLength(0);

    transport.sendEnabled = true;
    transport.emitClose({ code: 1006, reason: "network unavailable", willReconnect: true });
    transport.emit(registeredMessage());

    expect(transport.types().filter((type) => type === "worker.execution.event")).toHaveLength(1);
  });

  it("stops the container and reports cancellation", async () => {
    await startAgent();
    await launchClaimedJob();

    transport.emit(
      message("worker.job.cancel", {
        jobId: IDS.job,
        leaseId: IDS.lease,
        reason: "user cancelled",
        requestedAt: new Date().toISOString(),
      }),
    );

    await waitFor(() => transport.last("worker.job.cancelled") !== undefined);

    expect(runtime.stopCalls).toHaveLength(1);
    expect(runtime.containers.size).toBe(0);
    expect(transport.last("worker.job.cancelled")?.payload.reason).toBe("user cancelled");
  });

  it("cancels a restored assignment that was already cancellation-requested", async () => {
    await startAgent();

    transport.emit(
      message(
        "worker.job.assigned",
        assignment({
          status: "running",
          cancellationRequestedAt: new Date().toISOString(),
          cancellationReason: "cancelled while offline",
        }),
      ),
    );

    await waitFor(() => transport.last("worker.job.cancelled") !== undefined);

    expect(runtime.createCalls).toHaveLength(0);
    expect(transport.last("worker.job.running")).toBeUndefined();
    expect(transport.last("worker.job.cancelled")?.payload.reason).toBe("cancelled while offline");
  });

  it("removes a container when a retryable failure requeues the job", async () => {
    await startAgent();
    await launchClaimedJob();

    transport.emit(
      message("worker.job.updated", {
        jobId: IDS.job,
        status: "queued",
        leaseId: null,
        attempt: 1,
        updatedAt: new Date().toISOString(),
        finishedAt: null,
        failureCode: null,
        cancellationRequestedAt: null,
        generationInterruptRequestedAt: null,
      }),
    );

    await waitFor(() => runtime.containers.size === 0);

    expect(runtime.stopCalls).toHaveLength(1);
    expect(runtime.removeCalls).toHaveLength(1);
  });

  it("defers cancellation until a launching container is ready", async () => {
    await startAgent();
    let releaseStart: (() => void) | undefined;
    runtime.startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });

    transport.emit(message("worker.job.claimed", assignment()));
    await waitFor(() => runtime.startCalls.length === 1);
    transport.emit(
      message("worker.job.cancel", {
        jobId: IDS.job,
        leaseId: IDS.lease,
        reason: "cancelled during launch",
        requestedAt: new Date().toISOString(),
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.stopCalls).toHaveLength(0);

    releaseStart?.();
    await waitFor(() => transport.last("worker.job.cancelled") !== undefined);

    expect(runtime.stopCalls).toHaveLength(1);
    expect(runtime.containers.size).toBe(0);
    expect(transport.last("worker.job.failed")).toBeUndefined();
  });

  it("writes a generation interrupt command for a running job", async () => {
    const { harnessFiles } = await import("../src/harness.ts");
    await startAgent();
    await launchClaimedJob();

    transport.emit(
      message("worker.execution.generation_interrupt", {
        jobId: IDS.job,
        leaseId: IDS.lease,
        reason: "esc",
        requestedAt: new Date().toISOString(),
      }),
    );

    await waitFor(() => [...runtime.containers.values()][0] !== undefined);
    const container = [...runtime.containers.values()][0];
    const workspacePath = container?.mounts[0]?.source ?? "";
    let commands = "";
    await waitFor(() => {
      try {
        commands = require("node:fs").readFileSync(
          harnessFiles(workspacePath).hostCommands,
          "utf8",
        );
      } catch {
        commands = "";
      }
      return commands.includes('"type":"generation.interrupt"');
    });
    expect(commands).toContain('"reason":"esc"');
  });

  it("defers generation interrupt until a launching container is ready", async () => {
    const { readFile } = await import("node:fs/promises");
    const { harnessFiles } = await import("../src/harness.ts");
    await startAgent();
    let releaseStart: (() => void) | undefined;
    runtime.startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });

    transport.emit(message("worker.job.claimed", assignment()));
    await waitFor(() => runtime.startCalls.length === 1);
    transport.emit(
      message("worker.execution.generation_interrupt", {
        jobId: IDS.job,
        leaseId: IDS.lease,
        reason: "esc",
        requestedAt: new Date().toISOString(),
      }),
    );

    const container = [...runtime.containers.values()][0];
    const workspacePath = container?.mounts[0]?.source ?? "";
    await new Promise((resolve) => setImmediate(resolve));
    const before = await readFile(harnessFiles(workspacePath).hostCommands, "utf8");
    expect(before).not.toContain('"type":"generation.interrupt"');

    releaseStart?.();
    await waitFor(() => transport.last("worker.job.running") !== undefined);
    await waitFor(() => {
      try {
        return require("node:fs")
          .readFileSync(harnessFiles(workspacePath).hostCommands, "utf8")
          .includes('"type":"generation.interrupt"');
      } catch {
        return false;
      }
    });
  });

  it("delivers generation interrupts across multiple interrupt/resume cycles", async () => {
    const { readFile } = await import("node:fs/promises");
    const { harnessFiles } = await import("../src/harness.ts");
    await startAgent();
    await launchClaimedJob();
    const container = [...runtime.containers.values()][0];
    const workspacePath = container?.mounts[0]?.source ?? "";
    const files = harnessFiles(workspacePath);

    const emitInterrupt = async (requestedAt: string) => {
      transport.emit(
        message("worker.execution.generation_interrupt", {
          jobId: IDS.job,
          leaseId: IDS.lease,
          reason: "esc",
          requestedAt,
        }),
      );
      await waitFor(() => {
        try {
          return readFileSync(files.hostCommands, "utf8").includes(requestedAt);
        } catch {
          return false;
        }
      });
    };
    const emitEvent = (eventId: string, type: string) => {
      agent.handleExecutionEvent(IDS.job, {
        eventId,
        type,
        schemaVersion: "1.0.0" as const,
        occurredAt: new Date().toISOString(),
        correlationId: IDS.execution,
        source: { component: "kairo-harness", instanceId: IDS.execution },
        payload: { jobId: IDS.job },
      });
    };

    await emitInterrupt("2026-01-02T00:00:01.000Z");
    emitEvent("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "execution.generation.interrupted");
    await emitInterrupt("2026-01-02T00:00:02.000Z");
    emitEvent("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "execution.generation.resumed");
    await emitInterrupt("2026-01-02T00:00:03.000Z");

    const commands = await readFile(files.hostCommands, "utf8");
    expect(commands).toContain("2026-01-02T00:00:01.000Z");
    expect(commands).toContain("2026-01-02T00:00:02.000Z");
    expect(commands).toContain("2026-01-02T00:00:03.000Z");
  });

  it("stops a local container after its lease expires while disconnected", async () => {
    await startAgent({ leaseRenewIntervalMs: 1_000 });
    transport.emit(
      message(
        "worker.job.assigned",
        assignment({
          status: "claimed",
          leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
        }),
      ),
    );
    await waitFor(() => transport.last("worker.job.running") !== undefined);
    transport.emitClose({ code: 1006, reason: "network unavailable", willReconnect: true });

    await waitFor(() => runtime.stopCalls.length > 0 && runtime.containers.size === 0, 3_000);

    expect(runtime.containers.size).toBe(0);
  });

  it("replaces a running container when a newer attempt is assigned", async () => {
    await startAgent();
    await launchClaimedJob();
    const firstContainer = runtime.startCalls[0] ?? "";

    transport.emit(
      message(
        "worker.job.assigned",
        assignment({
          status: "claimed",
          attempt: 2,
          leaseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        }),
      ),
    );

    await waitFor(() => runtime.createCalls.length === 2);

    expect(runtime.stopCalls).toContain(firstContainer);
    expect(runtime.containers.size).toBe(1);
  });

  it("ignores lease errors that belong to a previous assignment", async () => {
    await startAgent();
    await launchClaimedJob();

    transport.emit(
      message("worker.error", {
        code: "LEASE_EXPIRED",
        message: "Job lease has expired",
        jobId: IDS.job,
        leaseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(runtime.stopCalls).toHaveLength(0);
    expect(runtime.containers.size).toBe(1);
  });

  it("adopts a running container on reconnect", async () => {
    await startAgent();
    const path = await workspace.create(IDS.job, 1);
    const id = runtime.installContainer({
      jobId: IDS.job,
      organizationId: IDS.organization,
      executionId: IDS.execution,
      agentId: IDS.agent,
      workerId: IDS.worker,
      image: "kairo-harness:test",
      command: ["sleep", "60"],
      environment: {},
      user: "20001:20001",
      workspace: { hostPath: path, containerPath: "/workspace", readOnly: false },
      resources: {
        cpuCores: 1,
        memoryBytes: 536_870_912,
        pidsLimit: 128,
        tmpfsBytes: 67_108_864,
        timeoutMs: 5_000,
      },
      network: "none",
      labels: {
        "kairo.managed": "true",
        "kairo.jobId": IDS.job,
        "kairo.executionId": IDS.execution,
        "kairo.organizationId": IDS.organization,
        "kairo.agentId": IDS.agent,
        "kairo.workerId": IDS.worker,
        "kairo.attempt": "1",
      },
    });

    transport.emit(message("worker.job.assigned", assignment({ status: "running" })));

    await waitFor(() => transport.last("worker.job.running") !== undefined);

    expect(runtime.createCalls).toHaveLength(0);
    expect(runtime.startCalls).toHaveLength(0);
    expect(runtime.containers.has(id)).toBe(true);
  });

  it("revalidates an active container when the job is restored", async () => {
    await startAgent({ pollIntervalMs: 100_000 });
    await launchClaimedJob();
    runtime.containers.delete(runtime.startCalls[0] ?? "");

    transport.emit(message("worker.job.assigned", assignment({ status: "running" })));

    await waitFor(() => transport.last("worker.job.failed") !== undefined);

    expect(transport.last("worker.job.failed")?.payload.failureCode).toBe("CONTAINER_LOST");
  });

  it("fails a running assignment whose container was lost", async () => {
    await startAgent();

    transport.emit(message("worker.job.assigned", assignment({ status: "running" })));

    await waitFor(() => transport.last("worker.job.failed") !== undefined);

    expect(transport.last("worker.job.failed")?.payload.failureCode).toBe("CONTAINER_LOST");
    expect(transport.last("worker.job.failed")?.payload.retryable).toBe(false);
    expect(runtime.createCalls).toHaveLength(0);
  });

  it("only keeps one claim pending when capacity allows a single execution", async () => {
    await startAgent({ maxConcurrentExecutions: 1 });
    const payload = {
      organizationId: IDS.organization,
      executionId: IDS.execution,
      agentId: IDS.agent,
      requiredCapabilities: {},
      createdAt: new Date().toISOString(),
    };

    transport.emit(message("worker.job.available", { ...payload, jobId: IDS.job }));
    transport.emit(message("worker.job.available", { ...payload, jobId: IDS.otherJob }));

    expect(transport.types().filter((type) => type === "worker.job.claim")).toHaveLength(1);
  });

  it("defers available jobs until the runtime recovers", async () => {
    runtime.infoError = new Error("runtime unavailable");
    await startAgent();
    const payload = {
      jobId: IDS.job,
      organizationId: IDS.organization,
      executionId: IDS.execution,
      agentId: IDS.agent,
      requiredCapabilities: {},
      createdAt: new Date().toISOString(),
    };

    transport.emit(message("worker.job.available", payload));

    expect(transport.last("worker.job.claim")).toBeUndefined();

    runtime.infoError = undefined;
    transport.emit(registeredMessage());

    await waitFor(() => transport.last("worker.job.claim") !== undefined);
    expect(transport.last("worker.job.claim")?.payload.jobId).toBe(IDS.job);
  });

  it("closes the connection on a malformed control-plane message", async () => {
    await startAgent();

    transport.emitRaw("{not-json");

    await waitFor(() => transport.closeCalls.length > 0);

    expect(transport.closeCalls[0]?.code).toBe(4400);
  });

  it("stops a container when the server reports a lost lease", async () => {
    await startAgent();
    await launchClaimedJob();

    transport.emit(
      message("worker.error", {
        code: "LEASE_EXPIRED",
        message: "Job lease has expired",
        jobId: IDS.job,
        leaseId: IDS.lease,
      }),
    );

    await waitFor(() => runtime.containers.size === 0);

    expect(runtime.stopCalls).toHaveLength(1);
  });
});
