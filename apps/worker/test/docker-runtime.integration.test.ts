import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Dockerode from "dockerode";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DockerRuntime } from "../src/runtime/docker.ts";
import type { ContainerSpec, RuntimeContainerState } from "../src/runtime/types.ts";
import { WorkspaceManager } from "../src/workspace.ts";

const socketPath = process.env.KAIRO_TEST_RUNTIME_SOCKET;
const image =
  process.env.KAIRO_TEST_RUNTIME_IMAGE ?? "docker.io/library/python:3.13.13-slim-bookworm";
const containerUser =
  process.getuid?.() === 0
    ? { uid: 10_001, gid: 10_001 }
    : { uid: process.getuid?.() ?? 10_001, gid: process.getgid?.() ?? 10_001 };

function runtimeSpec(jobId: string, workspacePath: string, command: string[]): ContainerSpec {
  return {
    jobId,
    organizationId: randomUUID(),
    executionId: randomUUID(),
    agentId: randomUUID(),
    workerId: randomUUID(),
    image,
    command,
    environment: {},
    user: `${containerUser.uid}:${containerUser.gid}`,
    workspace: { hostPath: workspacePath, containerPath: "/workspace", readOnly: false },
    resources: {
      cpuCores: 0.5,
      memoryBytes: 268_435_456,
      pidsLimit: 64,
      tmpfsBytes: 33_554_432,
      timeoutMs: 30_000,
    },
    network: "none",
    labels: {
      "kairo.managed": "true",
      "kairo.jobId": jobId,
    },
  };
}

async function waitForExit(
  runtime: DockerRuntime,
  containerId: string,
  timeoutMs = 20_000,
): Promise<RuntimeContainerState> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await runtime.inspect(containerId);
    if (!state.running && (state.status === "exited" || state.status === "dead")) {
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Container did not exit before the test deadline");
}

describe.skipIf(!socketPath)("DockerRuntime integration", () => {
  let base: string;
  let workspace: WorkspaceManager;
  let runtime: DockerRuntime;
  let docker: Dockerode;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "kairo-docker-runtime-"));
    workspace = new WorkspaceManager({
      root: join(base, "workspaces"),
      containerUser,
    });
    await workspace.initialize();
    runtime = new DockerRuntime({ connection: { socketPath } });
    docker = new Dockerode({ socketPath });
  });

  afterAll(async () => {
    await runtime.close();
    await rm(base, { recursive: true, force: true });
  });

  it("runs a container, captures its output, and cleans it up", async () => {
    const jobId = randomUUID();
    const path = await workspace.create(jobId, 1);
    const spec = runtimeSpec(jobId, path, ["python", "-c", "print('hello from kairo')"]);

    const created = await runtime.create(spec);
    try {
      const raw = await docker.getContainer(created.id).inspect();
      expect(raw.Config.User).toBe(`${containerUser.uid}:${containerUser.gid}`);
      expect(raw.HostConfig.ReadonlyRootfs).toBe(true);
      expect(raw.HostConfig.NetworkMode).toBe("none");
      expect(raw.HostConfig.Privileged).toBe(false);
      expect(raw.HostConfig.CapDrop?.length).toBeGreaterThan(0);
      expect(raw.HostConfig.CapDrop).not.toContain("CAP_SYS_ADMIN");
      expect(
        raw.HostConfig.SecurityOpt?.some((value: string) => value.startsWith("no-new-privileges")),
      ).toBe(true);
      expect(raw.HostConfig.PidsLimit).toBe(64);
      expect(raw.HostConfig.Tmpfs).toHaveProperty("/tmp");

      await runtime.start(created.id);
      const exited = await waitForExit(runtime, created.id);
      expect(exited.exitCode).toBe(0);
      const logs = await runtime.logs(created.id, { tailLines: 100, maxBytes: 16_384 });
      expect(logs.stdout).toContain("hello from kairo");
    } finally {
      await runtime.remove(created.id);
      await workspace.cleanup(path);
    }
  });

  it("stops a running container", async () => {
    const jobId = randomUUID();
    const path = await workspace.create(jobId, 1);
    const spec = runtimeSpec(jobId, path, ["sleep", "30"]);
    const created = await runtime.create(spec);
    try {
      await runtime.start(created.id);

      const running = await runtime.inspect(created.id);
      expect(running.running).toBe(true);

      await runtime.stop(created.id, { gracePeriodMs: 1_000 });
      const exited = await waitForExit(runtime, created.id);
      expect(exited.running).toBe(false);
    } finally {
      await runtime.remove(created.id);
      await workspace.cleanup(path);
    }
  });
});
