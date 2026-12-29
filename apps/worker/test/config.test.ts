import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "../src/config.ts";

describe("loadWorkerConfig", () => {
  it("loads safe defaults", () => {
    const config = loadWorkerConfig({ KAIRO_WORKER_TOKEN: "token" });

    expect(config.controlPlaneUrl).toBe("ws://127.0.0.1:3000/v1/workers/connect");
    expect(config.runtimeImage).toBe("kairo-harness:local");
    expect(config.containerCommand).toEqual(["python", "-m", "kairo_harness"]);
    expect(config.containerUser.uid).not.toBe(0);
    expect(config.containerUser.gid).not.toBe(0);
    expect(config.network).toBe("none");
    expect(config.credentialInjection).toBe(false);
    expect(config.toolUser.gid).toBe(config.containerUser.gid);
    expect(config.toolUser.uid).not.toBe(config.containerUser.uid);
    expect(config.toolUser.uid).not.toBe(0);
  });

  it("configures a distinct non-root tool user sharing the workspace group", () => {
    const containerUid = process.getuid && process.getuid() !== 0 ? process.getuid() : 10_001;
    const containerGid = process.getgid ? process.getgid() : 10_001;
    const containerGidSafe = containerGid === 0 ? containerUid : containerGid;
    const toolUid = containerUid === 10_001 ? 10_002 : 10_001;
    const config = loadWorkerConfig({
      KAIRO_WORKER_TOKEN: "token",
      ...(process.getuid && process.getuid() === 0
        ? { KAIRO_CONTAINER_USER: `${containerUid}:${containerGidSafe}` }
        : {}),
      KAIRO_TOOL_USER: String(toolUid),
    });

    expect(config.toolUser).toEqual({
      uid: toolUid,
      gid: config.containerUser.gid,
    });
  });

  it("defaults the tool user to a distinct uid for both root and non-root workers", () => {
    const containerUid = process.getuid && process.getuid() !== 0 ? process.getuid() : 10_001;
    const expectedToolUid = containerUid === 10_001 ? 10_002 : 10_001;
    const config = loadWorkerConfig({ KAIRO_WORKER_TOKEN: "token" });
    expect(config.toolUser.uid).toBe(expectedToolUid);
    expect(config.toolUser.uid).not.toBe(config.containerUser.uid);
  });

  it("rejects same-uid or root tool users", () => {
    const containerUid = process.getuid && process.getuid() !== 0 ? process.getuid() : 10_001;
    const env: NodeJS.ProcessEnv = { KAIRO_WORKER_TOKEN: "token" };
    if (process.getuid?.() === 0) {
      env.KAIRO_CONTAINER_USER = `${containerUid}:${containerUid}`;
    }

    expect(() => loadWorkerConfig({ ...env, KAIRO_TOOL_USER: String(containerUid) })).toThrow(
      /KAIRO_TOOL_USER.*must differ from KAIRO_CONTAINER_USER/,
    );
    expect(() => loadWorkerConfig({ ...env, KAIRO_TOOL_USER: "0" })).toThrow(/KAIRO_TOOL_USER/);
    expect(() => loadWorkerConfig({ ...env, KAIRO_TOOL_USER: "0:1000" })).toThrow(
      /KAIRO_TOOL_USER/,
    );
    expect(() => loadWorkerConfig({ ...env, KAIRO_TOOL_USER: "abc" })).toThrow(/KAIRO_TOOL_USER/);
  });

  it("rejects a container uid different from the worker uid on non-root workers", () => {
    const currentUid = process.getuid?.() ?? 0;
    const currentGid = process.getgid?.() ?? 10_001;
    if (currentUid === 0) {
      expect(
        loadWorkerConfig({
          KAIRO_WORKER_TOKEN: "token",
          KAIRO_CONTAINER_USER: "10001:10001",
        }).containerUser,
      ).toEqual({ uid: 10_001, gid: 10_001 });
      return;
    }
    const otherUid = currentUid === 10_001 ? 10_002 : 10_001;
    expect(() =>
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_CONTAINER_USER: `${otherUid}:${currentGid}`,
      }),
    ).toThrow(/a non-root worker must use its own uid/);
  });

  it("only enables container credentials when explicitly allowed", () => {
    expect(
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_ALLOW_CONTAINER_CREDENTIALS: "true",
      }).credentialInjection,
    ).toBe(true);
    expect(() =>
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_ALLOW_CONTAINER_CREDENTIALS: "yes",
      }),
    ).toThrow(/KAIRO_ALLOW_CONTAINER_CREDENTIALS/);
  });

  it("requires a worker token", () => {
    expect(() => loadWorkerConfig({})).toThrow(/KAIRO_WORKER_TOKEN/);
  });

  it("rejects root execution users", () => {
    expect(() =>
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_CONTAINER_USER: "0:0",
      }),
    ).toThrow(/must not run as root/);
  });

  it("rejects unsupported network policies", () => {
    expect(() =>
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_CONTAINER_NETWORK: "bridge",
      }),
    ).toThrow(/network policy/);
  });

  it("requires an absolute workspace root", () => {
    expect(() =>
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_WORKSPACE_ROOT: "relative/path",
      }),
    ).toThrow(/KAIRO_WORKSPACE_ROOT/);
  });

  it("parses Docker host connections", () => {
    const config = loadWorkerConfig({
      KAIRO_WORKER_TOKEN: "token",
      DOCKER_HOST: "tcp://127.0.0.1:2375",
    });

    expect(config.runtime.host).toBe("127.0.0.1");
    expect(config.runtime.port).toBe(2375);
    expect(config.runtime.protocol).toBe("http");
  });

  it("parses a configurable command and worker labels", () => {
    const config = loadWorkerConfig({
      KAIRO_WORKER_TOKEN: "token",
      KAIRO_CONTAINER_COMMAND: '["python","-c","print(1)"]',
      KAIRO_WORKER_LABELS: '{"region":"test"}',
      KAIRO_WORKER_MAX_CONCURRENT_EXECUTIONS: "2",
    });

    expect(config.containerCommand).toEqual(["python", "-c", "print(1)"]);
    expect(config.labels).toEqual({ region: "test" });
    expect(config.maxConcurrentExecutions).toBe(2);
  });

  it("rejects invalid JSON commands", () => {
    expect(() =>
      loadWorkerConfig({
        KAIRO_WORKER_TOKEN: "token",
        KAIRO_CONTAINER_COMMAND: "not-json",
      }),
    ).toThrow(/KAIRO_CONTAINER_COMMAND/);
  });
});
