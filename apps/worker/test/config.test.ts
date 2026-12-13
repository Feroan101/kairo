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
