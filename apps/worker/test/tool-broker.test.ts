import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContainerExecResult } from "../src/runtime/types.ts";
import { type ToolExecResponse, ToolExecutionBroker } from "../src/tool-broker.ts";
import { FakeRuntime, IDS, silentLogger, waitFor } from "./support.ts";

const containerUser =
  process.getuid?.() && process.getuid() !== 0
    ? { uid: process.getuid(), gid: process.getgid?.() ?? 1_000 }
    : { uid: 10_001, gid: 10_001 };
const toolUser = { uid: containerUser.uid + 1, gid: containerUser.gid };

function okResult(overrides: Partial<ContainerExecResult> = {}): ContainerExecResult {
  return {
    exitCode: 0,
    stdout: "ok",
    stderr: "",
    timedOut: false,
    truncated: false,
    ...overrides,
  };
}

function requestLine(overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify({
    schemaVersion: "1.0.0",
    requestId: "req-1",
    argv: ["echo", "hi"],
    ...overrides,
  })}\n`;
}

function sendRaw(socketPath: string, payload: string): Promise<ToolExecResponse> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    let data = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("Timed out waiting for broker response"));
    }, 5_000);
    socket.setTimeout(5_000);
    socket.on("connect", () => {
      socket.end(payload);
    });
    socket.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
    });
    socket.on("end", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(data.trim()) as ToolExecResponse);
      } catch (error) {
        reject(error);
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function expectSocketGone(socketPath: string): Promise<void> {
  let connected = true;
  try {
    const response = await sendRaw(socketPath, requestLine());
    connected = true;
    expect(response.ok).toBe(false);
  } catch (error) {
    connected = false;
    expect((error as NodeJS.ErrnoException).code).toMatch(/^(ENOENT|ECONNREFUSED)$/);
  }
  if (connected) {
    throw new Error("Expected broker socket to refuse connections");
  }
}

describe("ToolExecutionBroker", () => {
  let base: string;
  let hostIpcDirectory: string;
  let hostSocket: string;
  let runtime: FakeRuntime;
  let brokers: ToolExecutionBroker[];

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "kb-"));
    hostIpcDirectory = join(base, "ipc");
    hostSocket = join(hostIpcDirectory, "exec.sock");
    runtime = new FakeRuntime();
    runtime.execResult = okResult();
    runtime.containers.set(IDS.connection, {
      id: IDS.connection,
      name: "kairo-test-container",
      image: "kairo-harness:test",
      status: "running",
      running: true,
      exitCode: null,
      oomKilled: false,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      finishedAt: null,
      labels: {},
      mounts: [],
    });
    brokers = [];
  });

  afterEach(async () => {
    await Promise.all(brokers.map((broker) => broker.close()));
    await rm(base, { recursive: true, force: true });
  });

  function makeBroker(
    overrides: Partial<ConstructorParameters<typeof ToolExecutionBroker>[0]> = {},
  ): ToolExecutionBroker {
    const broker = new ToolExecutionBroker({
      backend: runtime,
      logger: silentLogger,
      hostIpcDirectory,
      hostSocket,
      containerUser,
      toolUser,
      getContainerId: () => IDS.connection,
      isStopping: () => false,
      ...overrides,
    });
    brokers.push(broker);
    return broker;
  }

  it("executes commands only as toolUser with a scrubbed environment", async () => {
    runtime.execResult = okResult({ exitCode: 7, stdout: "seven", stderr: "warn" });
    const broker = makeBroker({
      baseEnvironment: {
        OPENAI_API_KEY: "sk-secret",
        KAIRO_OPENAI_BASE_URL: "https://api.example.test",
        PATH: "/custom/bin",
        LANG: "C.UTF-8",
      },
    });
    await broker.start();

    const response = await sendRaw(
      hostSocket,
      requestLine({ cwd: "/workspace/src", timeoutSeconds: 12 }),
    );

    expect(response).toEqual({
      schemaVersion: "1.0.0",
      requestId: "req-1",
      ok: true,
      exitCode: 7,
      stdout: "seven",
      stderr: "warn",
      timedOut: false,
      truncated: false,
    });
    expect(runtime.execCalls).toHaveLength(1);
    const call = runtime.execCalls[0];
    expect(call?.containerId).toBe(IDS.connection);
    expect(call?.options.user).toBe(`${toolUser.uid}:${toolUser.gid}`);
    expect(call?.options.user).not.toBe(`${containerUser.uid}:${containerUser.gid}`);
    expect(call?.options.command).toEqual([
      "timeout",
      "--signal=TERM",
      "--kill-after=2",
      "12",
      "echo",
      "hi",
    ]);
    expect(call?.options.workingDir).toBe("/workspace/src");
    expect(call?.options.timeoutMs).toBe(22_000);
    expect(call?.options.environment).toMatchObject({
      PATH: "/custom/bin",
      LANG: "C.UTF-8",
      HOME: "/tmp",
      OPENAI_API_KEY: "",
      KAIRO_OPENAI_BASE_URL: "",
    });
  });

  it("defaults working directory and timeout when omitted", async () => {
    const broker = makeBroker();
    await broker.start();

    const response = await sendRaw(hostSocket, requestLine());

    expect(response.ok).toBe(true);
    expect(runtime.execCalls[0]?.options.workingDir).toBe("/workspace");
    expect(runtime.execCalls[0]?.options.command).toContain("60");
    expect(runtime.execCalls[0]?.options.timeoutMs).toBe(70_000);
  });

  it("rejects identity/environment overrides, cwd escapes, and NUL arguments", async () => {
    const broker = makeBroker();
    await broker.start();

    const payloads = [
      requestLine({ user: "0:0" }),
      requestLine({ uid: 0, gid: 0 }),
      requestLine({ env: { OPENAI_API_KEY: "leak" } }),
      requestLine({ environment: { PATH: "/evil" } }),
      requestLine({ containerId: "other-container" }),
      requestLine({ schemaVersion: "2.0.0" }),
      requestLine({ argv: [] }),
      requestLine({ argv: ["echo", "bad\0arg"] }),
      requestLine({ cwd: "/etc" }),
      requestLine({ cwd: "/workspace/../../etc" }),
      requestLine({ cwd: "relative" }),
      requestLine({ cwd: "/workspace\0/etc" }),
      requestLine({ timeoutSeconds: 0 }),
      requestLine({ timeoutSeconds: 601 }),
      requestLine({ timeoutSeconds: 1.5 }),
    ];

    for (const payload of payloads) {
      const response = await sendRaw(hostSocket, payload);
      expect(response.ok).toBe(false);
      if (!response.ok) {
        expect(response.error.code).toBe("INVALID_REQUEST");
      }
    }
    expect(runtime.execCalls).toHaveLength(0);
  });

  it("rejects malformed JSON and oversized requests", async () => {
    const broker = makeBroker();
    await broker.start();

    const invalidJson = await sendRaw(hostSocket, "{not json}\n");
    expect(invalidJson).toMatchObject({
      ok: false,
      requestId: null,
      error: { code: "INVALID_REQUEST" },
    });

    const oversized = await sendRaw(hostSocket, "x".repeat(70_000));
    expect(oversized).toMatchObject({
      ok: false,
      requestId: null,
      error: { code: "INVALID_REQUEST" },
    });

    expect(runtime.execCalls).toHaveLength(0);
  });

  it("returns sanitized failures when backend exec fails", async () => {
    runtime.execHandler = () => {
      throw new Error("exec exploded\nwith\r\nlines\0");
    };
    const broker = makeBroker();
    await broker.start();

    const response = await sendRaw(hostSocket, requestLine());

    expect(response.ok).toBe(false);
    if (!response.ok) {
      expect(response.requestId).toBe("req-1");
      expect(response.error.code).toBe("EXEC_FAILED");
      expect(response.error.message).not.toMatch(/[\0\r\n]/);
      expect(response.error.message).toContain("exec exploded");
    }
  });

  it("enforces concurrent exec limits", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runtime.execHandler = async () => {
      await gate;
      return okResult();
    };
    const broker = makeBroker({ maxConcurrentExec: 1 });
    await broker.start();

    const first = sendRaw(hostSocket, requestLine({ requestId: "first" }));
    await waitFor(() => runtime.execCalls.length === 1);

    const second = await sendRaw(hostSocket, requestLine({ requestId: "second" }));
    expect(second).toMatchObject({ ok: false, error: { code: "BROKER_BUSY" } });

    release?.();
    const firstResponse = await first;
    expect(firstResponse.ok).toBe(true);
    expect(runtime.execCalls).toHaveLength(1);
  });

  it("rejects work while stopping, closed, or without a container", async () => {
    const stopping = makeBroker({ isStopping: () => true });
    await stopping.start();
    expect(await sendRaw(hostSocket, requestLine())).toMatchObject({
      ok: false,
      error: { code: "BROKER_STOPPING" },
    });
    await stopping.close();

    await rm(hostIpcDirectory, { recursive: true, force: true });
    const unready = makeBroker({ getContainerId: () => undefined });
    await unready.start();
    expect(await sendRaw(hostSocket, requestLine())).toMatchObject({
      ok: false,
      error: { code: "CONTAINER_NOT_READY" },
    });
    await unready.close();

    expect(runtime.execCalls).toHaveLength(0);
  });

  it("creates a 0o600 socket in a 0o700 directory and removes it on idempotent close", async () => {
    const broker = makeBroker();
    await broker.start();

    const dirStat = await lstat(hostIpcDirectory);
    const socketStat = await lstat(hostSocket);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(socketStat.isSocket()).toBe(true);
    expect(socketStat.mode & 0o777).toBe(0o600);

    await broker.close();
    await broker.close();
    await expect(lstat(hostSocket)).rejects.toMatchObject({ code: "ENOENT" });
    await expectSocketGone(hostSocket);
  });

  it("refuses to overwrite a regular file or symlink at the socket path", async () => {
    await mkdir(hostIpcDirectory, { recursive: true, mode: 0o700 });
    await chmod(hostIpcDirectory, 0o700);
    await writeFile(hostSocket, "not a socket", { mode: 0o600 });

    const fileBroker = makeBroker();
    await expect(fileBroker.start()).rejects.toMatchObject({ code: "HARNESS_CHANNEL_UNTRUSTED" });
    await expect(fileBroker.close()).resolves.toBeUndefined();
    await expect(lstat(hostSocket).then((s) => s.isFile())).resolves.toBe(true);

    const victim = join(base, "victim.sock-target");
    await writeFile(victim, "keep me", { mode: 0o600 });
    await rm(hostSocket);
    await symlink(victim, hostSocket);

    const linkBroker = makeBroker();
    await expect(linkBroker.start()).rejects.toMatchObject({ code: "HARNESS_CHANNEL_UNTRUSTED" });
    await linkBroker.close();
    await linkBroker.close();

    const after = await lstat(hostSocket);
    expect(after.isSymbolicLink()).toBe(true);
  });

  it("rejects excessively long socket paths before listening", async () => {
    const longDir = join(base, "d".repeat(110));
    const broker = makeBroker({
      hostIpcDirectory: longDir,
      hostSocket: join(longDir, "exec.sock"),
    });
    await expect(broker.start()).rejects.toMatchObject({ code: "HARNESS_CHANNEL_UNTRUSTED" });
  });
});
