import type Dockerode from "dockerode";
import { describe, expect, it } from "vitest";
import { DockerRuntime } from "../src/runtime/docker.ts";
import type { ContainerSpec, RuntimeContainerState } from "../src/runtime/types.ts";
import { validateContainerSpec, validateManagedContainer } from "../src/runtime/validation.ts";
import { IDS } from "./support.ts";

function spec(overrides: Partial<ContainerSpec> = {}): ContainerSpec {
  return {
    jobId: IDS.job,
    organizationId: IDS.organization,
    executionId: IDS.execution,
    agentId: IDS.agent,
    workerId: IDS.worker,
    image: "kairo-harness:test",
    command: ["python", "-c", "print('hello')"],
    environment: { KAIRO_TEST: "1" },
    user: "20001:20001",
    workspace: {
      hostPath: "/tmp/kairo/workspaces/job",
      containerPath: "/workspace",
      readOnly: false,
    },
    resources: {
      cpuCores: 1,
      memoryBytes: 536_870_912,
      pidsLimit: 128,
      tmpfsBytes: 67_108_864,
      timeoutMs: 60_000,
    },
    network: "none",
    labels: {
      "kairo.managed": "true",
      "kairo.jobId": IDS.job,
    },
    ...overrides,
  };
}

function inspectInfo(
  options: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): unknown {
  const hostConfig = options.HostConfig as {
    Mounts?: Array<{ Source: string; Target: string; ReadOnly: boolean }>;
  };
  return {
    Id: "container-1",
    Name: "/kairo-job-test",
    Image: options.Image,
    Config: {
      Image: options.Image,
      Labels: options.Labels,
      User: options.User,
      Env: options.Env ?? [],
      Cmd: options.Cmd ?? [],
    },
    State: {
      Status: "created",
      Running: false,
      Paused: false,
      Restarting: false,
      OOMKilled: false,
      Dead: false,
      Pid: 0,
      ExitCode: 0,
      Error: "",
      StartedAt: "0001-01-01T00:00:00Z",
      FinishedAt: "0001-01-01T00:00:00Z",
    },
    Created: new Date().toISOString(),
    Mounts: (hostConfig.Mounts ?? []).map((mount) => ({
      Type: "bind",
      Source: mount.Source,
      Destination: mount.Target,
      RW: !mount.ReadOnly,
      Mode: "",
      Propagation: "rprivate",
    })),
    ...overrides,
  };
}

describe("container specification validation", () => {
  it("accepts a restricted specification", () => {
    expect(() => validateContainerSpec(spec())).not.toThrow();
  });

  it("rejects root users", () => {
    expect(() => validateContainerSpec(spec({ user: "0:0" }))).toThrow(/non-root/);
  });

  it("rejects arbitrary network policies", () => {
    expect(() => validateContainerSpec(spec({ network: "bridge" as "none" }))).toThrow(
      /network policy/,
    );
  });

  it("rejects invalid environment keys", () => {
    expect(() => validateContainerSpec(spec({ environment: { "BAD KEY": "x" } }))).toThrow(
      /environment/,
    );
  });

  it("rejects an invalid workspace destination", () => {
    expect(() =>
      validateContainerSpec(
        spec({
          workspace: {
            hostPath: "/tmp/kairo/workspace",
            containerPath: "/other",
            readOnly: false,
          },
        }),
      ),
    ).toThrow(/workspace/);
  });

  it("rejects a control channel inside the workspace", () => {
    expect(() =>
      validateContainerSpec(
        spec({
          controlChannel: {
            hostPath: "/tmp/kairo/workspaces/job/.kairo-control",
            containerPath: "/kairo-control",
          },
        }),
      ),
    ).toThrow(/outside the execution workspace/);
  });

  it("rejects an arbitrary control channel destination", () => {
    expect(() =>
      validateContainerSpec(
        spec({
          controlChannel: {
            hostPath: "/tmp/kairo/workspaces/job.control",
            containerPath: "/workspace/.kairo/commands",
          },
        }),
      ),
    ).toThrow(/control channel container path/);
  });

  it("validates managed container ownership", () => {
    const state = {
      labels: { "kairo.managed": "true", "kairo.jobId": IDS.job },
    } as unknown as RuntimeContainerState;

    expect(() => validateManagedContainer(state, IDS.job)).not.toThrow();
    expect(() => validateManagedContainer(state, IDS.otherJob)).toThrow(/different job/);
  });
});

describe("DockerRuntime", () => {
  it("maps a container specification to restricted Docker options", async () => {
    const created: Array<Record<string, unknown>> = [];
    const container = {
      inspect: async () => inspectInfo(created[0] ?? {}),
    };
    const docker = {
      info: async () => ({
        ServerVersion: "27.0.0",
        OSType: "linux",
        Architecture: "x64",
        NCPU: 4,
        MemTotal: 8_589_934_592,
      }),
      createContainer: async (options: Record<string, unknown>) => {
        created.push(options);
        return container;
      },
      getContainer: () => container,
      listContainers: async () => [],
    } as unknown as Dockerode;

    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });

    const state = await runtime.create(spec());
    const options = created[0];
    const hostConfig = options?.HostConfig as Record<string, unknown>;

    expect(state.status).toBe("created");
    expect(options?.User).toBe("20001:20001");
    expect(options?.NetworkDisabled).toBe(true);
    expect(options?.WorkingDir).toBe("/workspace");
    expect(hostConfig.CapDrop).toEqual(["ALL"]);
    expect(hostConfig.SecurityOpt).toEqual(["no-new-privileges:true"]);
    expect(hostConfig.Privileged).toBe(false);
    expect(hostConfig.ReadonlyRootfs).toBe(true);
    expect(hostConfig.NetworkMode).toBe("none");
    expect(hostConfig.NanoCpus).toBe(1_000_000_000);
    expect(hostConfig.Memory).toBe(536_870_912);
    expect(hostConfig.MemorySwap).toBe(536_870_912);
    expect(hostConfig.PidsLimit).toBe(128);
    expect(hostConfig.Mounts).toEqual([
      {
        Type: "bind",
        Source: "/tmp/kairo/workspaces/job",
        Target: "/workspace",
        ReadOnly: false,
        BindOptions: { Propagation: "rprivate" },
      },
    ]);
    expect(hostConfig.Tmpfs).toEqual({
      "/tmp": "rw,noexec,nosuid,nodev,size=67108864",
    });
  });

  it("mounts the control channel read-only outside the workspace", async () => {
    const created: Array<Record<string, unknown>> = [];
    const container = {
      inspect: async () => inspectInfo(created[0] ?? {}),
    };
    const docker = {
      info: async () => ({
        ServerVersion: "27.0.0",
        OSType: "linux",
        Architecture: "x64",
        NCPU: 4,
        MemTotal: 8_589_934_592,
      }),
      createContainer: async (options: Record<string, unknown>) => {
        created.push(options);
        return container;
      },
      getContainer: () => container,
      listContainers: async () => [],
    } as unknown as Dockerode;

    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });

    await runtime.create(
      spec({
        controlChannel: {
          hostPath: "/tmp/kairo/workspaces/job.control",
          containerPath: "/kairo-control",
        },
      }),
    );
    const hostConfig = created[0]?.HostConfig as Record<string, unknown>;
    expect(hostConfig.Mounts).toEqual([
      {
        Type: "bind",
        Source: "/tmp/kairo/workspaces/job",
        Target: "/workspace",
        ReadOnly: false,
        BindOptions: { Propagation: "rprivate" },
      },
      {
        Type: "bind",
        Source: "/tmp/kairo/workspaces/job.control",
        Target: "/kairo-control",
        ReadOnly: true,
        BindOptions: { Propagation: "rprivate" },
      },
    ]);
  });

  it("reads runtime information", async () => {
    const docker = {
      info: async () => ({
        ServerVersion: "27.0.0",
        OSType: "linux",
        Architecture: "x64",
        NCPU: 4,
        MemTotal: 8_589_934_592,
      }),
    } as unknown as Dockerode;
    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });

    await expect(runtime.info()).resolves.toEqual({
      runtime: "docker",
      version: "27.0.0",
      os: "linux",
      architecture: "x64",
      cpuCount: 4,
      memoryBytes: 8_589_934_592,
    });
  });

  it("demultiplexes bounded container logs", async () => {
    const frame = (stream: number, text: string): Buffer => {
      const payload = Buffer.from(text);
      const header = Buffer.alloc(8);
      header[0] = stream;
      header.writeUInt32BE(payload.length, 4);
      return Buffer.concat([header, payload]);
    };
    const docker = {
      getContainer: () => ({
        logs: async () => Buffer.concat([frame(1, "hello\n"), frame(2, "warning\n")]),
      }),
    } as unknown as Dockerode;
    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });

    const logs = await runtime.logs("container-1", { tailLines: 10, maxBytes: 100 });
    expect(logs.stdout).toBe("hello\n");
    expect(logs.stderr).toBe("warning\n");
    expect(logs.truncated).toBe(false);

    const truncated = await runtime.logs("container-1", { tailLines: 10, maxBytes: 3 });
    expect(truncated.stdout).toBe("hel");
    expect(truncated.truncated).toBe(true);
  });

  it("maps runtime connection failures", async () => {
    const docker = {
      info: async () => {
        throw Object.assign(new Error("no socket"), { code: "ENOENT" });
      },
    } as unknown as Dockerode;
    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });

    await expect(runtime.info()).rejects.toMatchObject({ code: "RUNTIME_UNAVAILABLE" });
  });
});
