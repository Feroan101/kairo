import { PassThrough } from "node:stream";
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

  it("rejects an output channel inside the workspace or overlapping the control channel", () => {
    expect(() =>
      validateContainerSpec(
        spec({
          outputChannel: {
            hostPath: "/tmp/kairo/workspaces/job/.kairo-output",
            containerPath: "/kairo-output",
          },
        }),
      ),
    ).toThrow(/outside the execution workspace/);
    expect(() =>
      validateContainerSpec(
        spec({
          controlChannel: {
            hostPath: "/tmp/kairo/workspaces/job.control",
            containerPath: "/kairo-control",
          },
          outputChannel: {
            hostPath: "/tmp/kairo/workspaces/job.control",
            containerPath: "/kairo-output",
          },
        }),
      ),
    ).toThrow(/separate from the control channel/);
    expect(() =>
      validateContainerSpec(
        spec({
          outputChannel: {
            hostPath: "/tmp/kairo/workspaces/job.control-out",
            containerPath: "/workspace/output",
          },
        }),
      ),
    ).toThrow(/output channel container path/);
  });

  it("validates the ipc channel destination and separation from other channels", () => {
    expect(() =>
      validateContainerSpec(
        spec({
          ipcChannel: {
            hostPath: "/tmp/kairo/workspaces/job.ipc",
            containerPath: "/workspace/ipc",
          },
        }),
      ),
    ).toThrow(/ipc channel container path/);
    expect(() =>
      validateContainerSpec(
        spec({
          controlChannel: {
            hostPath: "/tmp/kairo/workspaces/job.control",
            containerPath: "/kairo-control",
          },
          ipcChannel: {
            hostPath: "/tmp/kairo/workspaces/job.control/sub",
            containerPath: "/kairo-ipc",
          },
        }),
      ),
    ).toThrow(/separate from the control channel/);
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

  it("mounts the writable output channel separately from the read-only control channel", async () => {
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
        outputChannel: {
          hostPath: "/tmp/kairo/workspaces/job.control-out",
          containerPath: "/kairo-output",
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
      {
        Type: "bind",
        Source: "/tmp/kairo/workspaces/job.control-out",
        Target: "/kairo-output",
        ReadOnly: false,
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

  it("mounts output and ipc channels with expected read/write modes", async () => {
    const created: Array<Record<string, unknown>> = [];
    const container = {
      inspect: async () => inspectInfo(created[0] ?? {}),
    };
    const docker = {
      createContainer: async (options: Record<string, unknown>) => {
        created.push(options);
        return container;
      },
      getContainer: () => container,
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
        outputChannel: {
          hostPath: "/tmp/kairo/workspaces/job.control-out",
          containerPath: "/kairo-output",
        },
        ipcChannel: {
          hostPath: "/tmp/kairo/workspaces/job.ipc",
          containerPath: "/kairo-ipc",
        },
      }),
    );

    const hostConfig = created[0]?.HostConfig as {
      Mounts: Array<{ Target: string; ReadOnly: boolean }>;
    };
    expect(hostConfig.Mounts.map((mount) => [mount.Target, mount.ReadOnly])).toEqual([
      ["/workspace", false],
      ["/kairo-control", true],
      ["/kairo-output", false],
      ["/kairo-ipc", false],
    ]);
  });

  it("executes commands with bounded demuxed output and blanks inherited secrets", async () => {
    let receivedExec: Record<string, unknown> | undefined;
    const stream = new PassThrough();
    const execHandle = {
      start: async () => stream,
      inspect: async () => ({ ExitCode: 0, Running: false }),
    };
    const container = {
      inspect: async () => ({
        Config: {
          Env: ["OPENAI_API_KEY=sk-inherited-secret", "UNLISTED_TOKEN=tok-secret", "PATH=/usr/bin"],
        },
      }),
      exec: async (options: Record<string, unknown>) => {
        receivedExec = options;
        return execHandle;
      },
    };
    const docker = {
      getContainer: () => container,
      modem: {
        demuxStream: (input: PassThrough, out: PassThrough, err: PassThrough) => {
          input.on("data", (chunk: Buffer) => out.write(chunk));
          input.on("end", () => {
            err.write("warn-line");
            out.end();
            err.end();
          });
        },
      },
    } as unknown as Dockerode;
    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });
    const pending = runtime.exec("container-1", {
      command: ["echo", "hi"],
      user: "20002:20001",
      workingDir: "/workspace",
      environment: { OPENAI_API_KEY: "", PATH: "/custom/bin", HOME: "/tmp" },
      timeoutMs: 5_000,
    });
    stream.end("hello-out");
    const result = await pending;

    expect(result).toEqual({
      exitCode: 0,
      stdout: "hello-out",
      stderr: "warn-line",
      timedOut: false,
      truncated: false,
    });
    expect(receivedExec?.User).toBe("20002:20001");
    expect(receivedExec?.Cmd).toEqual(["echo", "hi"]);
    const env = receivedExec?.Env as string[];
    expect(env).toContain("UNLISTED_TOKEN=");
    expect(env).not.toContain("UNLISTED_TOKEN=tok-secret");
    expect(env).toContain("OPENAI_API_KEY=");
    expect(env).not.toContain("OPENAI_API_KEY=sk-inherited-secret");
    expect(env).toContain("PATH=/custom/bin");
  });

  it("marks timed-out execs when the worker timer fires", async () => {
    const stream = new PassThrough();
    const execHandle = {
      start: async () => stream,
      inspect: async () => ({ ExitCode: 124, Running: false }),
    };
    const docker = {
      getContainer: () => ({
        inspect: async () => ({ Config: { Env: [] } }),
        exec: async () => execHandle,
      }),
      modem: { demuxStream: () => undefined },
    } as unknown as Dockerode;
    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker,
    });

    const result = await runtime.exec("container-1", {
      command: ["sleep", "30"],
      user: "20002:20001",
      timeoutMs: 100,
    });

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBe(124);
  });

  it("rejects root exec users before calling Docker", async () => {
    const runtime = new DockerRuntime({
      connection: { socketPath: "/tmp/docker.sock" },
      docker: {
        getContainer: () => {
          throw new Error("must not be called");
        },
      } as unknown as Dockerode,
    });

    await expect(
      runtime.exec("container-1", {
        command: ["id"],
        user: "0:0",
        timeoutMs: 1_000,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CONTAINER_SPEC" });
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
