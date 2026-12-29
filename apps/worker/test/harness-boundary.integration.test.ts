import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type ContainerExit, ContainerManager } from "../src/container-manager.ts";
import { harnessFiles } from "../src/harness.ts";
import { DockerRuntime } from "../src/runtime/docker.ts";
import { WorkspaceManager } from "../src/workspace.ts";
import { assignment, IDS, silentLogger, waitFor } from "./support.ts";

const socketPath = process.env.KAIRO_TEST_RUNTIME_SOCKET;
const image =
  process.env.KAIRO_TEST_RUNTIME_IMAGE ?? "docker.io/library/python:3.13.13-slim-bookworm";

const isRoot = process.getuid?.() === 0;
const containerUser = isRoot
  ? { uid: 10_001, gid: 10_001 }
  : { uid: process.getuid?.() ?? 10_001, gid: process.getgid?.() ?? 10_001 };
const toolUser = { uid: containerUser.uid + 1, gid: containerUser.gid };

const HARNESS_SCRIPT = String.raw`
import argparse
import json
import os
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone

parser = argparse.ArgumentParser()
parser.add_argument("--input", required=True)
parser.add_argument("--events-file", required=True)
parser.add_argument("--commands-file", required=True)
parser.add_argument("--result-file", required=True)
args, _ = parser.parse_known_args(sys.argv[1:])

with open(args.input, encoding="utf-8") as fh:
    job = json.load(fh)

ident = {
    "jobId": job["jobId"],
    "executionId": job["executionId"],
    "organizationId": job["organizationId"],
    "attempt": job["attempt"],
}

def emit(event_type, extra=None):
    payload = dict(ident)
    if extra:
        payload.update(extra)
    envelope = {
        "eventId": str(uuid.uuid4()),
        "type": event_type,
        "schemaVersion": "1.0.0",
        "occurredAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "correlationId": ident["executionId"],
        "source": {"component": "kairo-harness", "instanceId": ident["executionId"]},
        "payload": payload,
    }
    fd = os.open(args.events_file, os.O_WRONLY | os.O_APPEND, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, (json.dumps(envelope) + "\n").encode("utf-8"))
        os.fsync(fd)
    finally:
        os.close(fd)

offset = 0
seen = set()
interrupted = False
emit("execution.started")
deadline = time.monotonic() + 90
while time.monotonic() < deadline:
    with open(args.commands_file, encoding="utf-8") as fh:
        fh.seek(offset)
        chunk = fh.read()
        offset = fh.tell()
    for line in chunk.splitlines():
        if not line.strip():
            continue
        cmd = json.loads(line)
        if cmd.get("type") == "generation.interrupt" and cmd.get("commandId") not in seen:
            seen.add(cmd.get("commandId"))
            interrupted = True
            emit("execution.generation.interrupted", {"commandId": cmd.get("commandId")})

    if os.path.exists("/workspace/complete-requested"):
        emit("execution.completed")
        result = {
            "schemaVersion": "1.0.0",
            "executionId": ident["executionId"],
            "status": "completed",
            "output": "harness-finished",
            "error": None,
        }
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(args.result_file), suffix=".tmp")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                json.dump(result, out)
                out.flush()
                os.fsync(out.fileno())
            os.replace(tmp, args.result_file)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
        break
    time.sleep(0.05)
`;

const ATTACK_SCRIPT = String.raw`
import json
import os
import signal
import socket

results = {}

def record(name, fn):
    try:
        fn()
        results[name] = {"ok": True, "errno": None}
    except OSError as exc:
        results[name] = {"ok": False, "errno": exc.errno}

def write_to(path, text, mode):
    with open(path, mode) as fh:
        fh.write(text)
        fh.flush()

def connect_unix(path):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(path)
    finally:
        s.close()

record("append_events", lambda: write_to("/kairo-output/events.jsonl", '{"type":"execution.completed"}\n', "a"))
record("overwrite_result", lambda: write_to("/kairo-output/result.json", '{"status":"completed","output":"forged"}', "w"))
record("unlink_events", lambda: os.unlink("/kairo-output/events.jsonl"))
record("rename_result", lambda: os.replace("/kairo-output/result.json", "/kairo-output/stolen.json"))
record("chmod_events", lambda: os.chmod("/kairo-output/events.jsonl", 0o666))
record("symlink_output", lambda: os.symlink("/kairo-control/commands.jsonl", "/kairo-output/forged-link"))
record("mkdir_output", lambda: os.mkdir("/kairo-output/evil"))
record("write_commands", lambda: write_to("/kairo-control/commands.jsonl", '{"type":"generation.interrupt"}\n', "a"))
record("overwrite_input", lambda: write_to("/kairo-control/execution.json", "{}", "w"))
record("unlink_command_file", lambda: os.unlink("/kairo-control/commands.jsonl"))
record("broker_socket_connect", lambda: connect_unix("/kairo-ipc/exec.sock"))
record("kill_pid1_probe", lambda: os.kill(1, 0))
record("signal_pid1", lambda: os.kill(1, signal.SIGWINCH))
record("proc_environ", lambda: open("/proc/1/environ", "rb").read(16))
record("proc_mem", lambda: open("/proc/1/mem", "rb"))
record("proc_fds", lambda: os.listdir("/proc/1/fd"))
record("workspace_write", lambda: write_to("/workspace/from-tool.txt", "from-tool", "w"))

status = {}
with open("/proc/self/status", encoding="utf-8") as fh:
    for line in fh:
        if line.startswith(("CapEff:", "NoNewPrivs:", "Uid:")):
            k, v = line.split(":", 1)
            status[k] = v.strip()

print(json.dumps({"results": results, "status": status, "envKey": os.environ.get("OPENAI_API_KEY")}))
`;

const HARNESS_CHANNEL_CHECK_SCRIPT = String.raw`
import errno
import json
import socket

out = {}

try:
    with open("/kairo-control/commands.jsonl", "a"):
        pass
    out["hControlWrite"] = "allowed"
except OSError as exc:
    out["hControlWrite"] = exc.errno

try:
    with open("/kairo-output/events.jsonl", "a"):
        pass
    out["hOutputWrite"] = "allowed"
except OSError as exc:
    out["hOutputWrite"] = exc.errno

s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
try:
    s.connect("/kairo-ipc/exec.sock")
    inner = "import json,os; print(json.dumps({'uid':os.getuid(),'key':os.environ.get('OPENAI_API_KEY'),'cwd':os.getcwd()}))"
    req = {"schemaVersion": "1.0.0", "requestId": "from-h", "argv": ["python", "-c", inner]}
    s.sendall((json.dumps(req) + "\n").encode())
    data = b""
    while True:
        chunk = s.recv(65536)
        if not chunk:
            break
        data += chunk
    out["brokerFromH"] = json.loads(data.decode())
except OSError as exc:
    out["brokerFromH"] = {"error": exc.errno}
finally:
    s.close()

print(json.dumps(out))
`;

interface BrokerReply {
  schemaVersion: string;
  requestId: string | null;
  ok: boolean;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
  error?: { code: string; message: string };
}

function sendSocketLine(socketPathToUse: string, payload: string): Promise<BrokerReply> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPathToUse });
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("Timed out waiting for broker socket"));
    }, 30_000);
    socket.on("connect", () => {
      socket.end(payload);
    });
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
    });
    socket.on("end", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(buffer.trim()) as BrokerReply);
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

async function expectPathMissing(path: string): Promise<void> {
  await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
}

describe.skipIf(!socketPath)("Harness UID boundary (real Docker)", () => {
  let base: string | undefined;
  let runtime: DockerRuntime | undefined;
  let managers: ContainerManager[];

  async function setup() {
    base = await mkdtemp(join(tmpdir(), "kairo-boundary-"));
    const workspace = new WorkspaceManager({
      root: join(base, "workspaces"),
      containerUser,
    });
    await workspace.initialize();
    runtime = new DockerRuntime({ connection: { socketPath: socketPath as string } });
    managers = [];
    return { base: base as string, workspace, runtime };
  }

  afterEach(async () => {
    for (const manager of managers ?? []) {
      await manager.close();
    }
    if (runtime) {
      await runtime.close();
    }
    if (base) {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("denies toolUser access to control, output, and broker channels and ignores forged stdout", {
    timeout: 90_000,
  }, async () => {
    const env = await setup();
    const delivered: Array<{ jobId: string; eventId: string; type: string }> = [];
    const exits: ContainerExit[] = [];
    const manager = new ContainerManager({
      backend: env.runtime,
      workspace: env.workspace,
      config: {
        cpuCores: 1,
        memoryBytes: 268_435_456,
        pidsLimit: 128,
        timeoutMs: 90_000,
        stopGraceMs: 2_000,
        pollIntervalMs: 50,
        outputTailBytes: 16_384,
        runtimeImage: image,
        allowedRuntimeImages: [image],
        containerCommand: ["python", "-u", "-c", HARNESS_SCRIPT],
        containerEnvironment: { OPENAI_API_KEY: "sk-super-secret-canary" },
        containerUser,
        toolUser,
        network: "none",
        credentialInjection: false,
      },
      logger: silentLogger,
      onExit: (exit) => exits.push(exit),
      onEvent: (jobId, event) => {
        delivered.push({ jobId, eventId: event.eventId, type: event.type });
        manager.acknowledgeEvent(jobId, event.eventId);
      },
    });
    managers.push(manager);

    const job = assignment({
      jobId: randomUUID(),
      executionId: randomUUID(),
      organizationId: randomUUID(),
      agentId: randomUUID(),
      attempt: 1,
    });
    const result = await manager.ensure(job, IDS.worker, { allowCreate: true });
    expect(result.kind).toBe("running");
    if (result.kind !== "running") {
      return;
    }
    const containerId = result.state.id;
    const workspacePath = result.workspacePath;
    const files = harnessFiles(workspacePath);

    await waitFor(() => delivered.some((entry) => entry.type === "execution.started"), 20_000);

    const attack = await env.runtime.exec(containerId, {
      command: ["python", "-c", ATTACK_SCRIPT],
      user: `${toolUser.uid}:${toolUser.gid}`,
      workingDir: "/workspace",
      environment: {},
      timeoutMs: 20_000,
    });
    expect(attack.timedOut).toBe(false);
    expect(attack.exitCode).toBe(0);
    const attackOut = JSON.parse(attack.stdout.trim().split("\n").at(-1) ?? "{}") as {
      results: Record<string, { ok: boolean; errno: number | null }>;
      status: Record<string, string>;
      envKey?: string;
    };

    const r = attackOut.results;
    expect(r.append_events?.ok).toBe(false);
    expect(r.overwrite_result?.ok).toBe(false);
    expect(r.unlink_events?.ok).toBe(false);
    expect(r.rename_result?.ok).toBe(false);
    expect(r.chmod_events?.ok).toBe(false);
    expect(r.symlink_output?.ok).toBe(false);
    expect(r.mkdir_output?.ok).toBe(false);
    for (const key of [
      "append_events",
      "overwrite_result",
      "unlink_events",
      "rename_result",
      "chmod_events",
      "symlink_output",
      "mkdir_output",
      "broker_socket_connect",
    ]) {
      expect(r[key]?.errno).toBe(13);
    }

    expect(r.write_commands?.ok).toBe(false);
    expect(r.overwrite_input?.ok).toBe(false);
    expect(r.unlink_command_file?.ok).toBe(false);
    expect([13, 30]).toContain(r.write_commands?.errno);
    expect([13, 30]).toContain(r.overwrite_input?.errno);
    expect([13, 30]).toContain(r.unlink_command_file?.errno);

    expect(r.kill_pid1_probe).toEqual({ ok: false, errno: 1 });
    expect(r.signal_pid1).toEqual({ ok: false, errno: 1 });
    expect(r.proc_environ?.ok).toBe(false);
    expect([1, 13]).toContain(r.proc_environ?.errno);
    expect(r.proc_mem?.ok).toBe(false);
    expect([1, 13]).toContain(r.proc_mem?.errno);
    expect(r.proc_fds?.ok).toBe(false);
    expect([1, 13]).toContain(r.proc_fds?.errno);

    expect(attackOut.status.CapEff).toBe("0000000000000000");
    expect(attackOut.status.NoNewPrivs).toBe("1");
    expect(attackOut.envKey ?? "").toBe("");

    expect(r.workspace_write).toEqual({ ok: true, errno: null });

    const hCheck = await env.runtime.exec(containerId, {
      command: ["python", "-c", HARNESS_CHANNEL_CHECK_SCRIPT],
      user: `${containerUser.uid}:${containerUser.gid}`,
      workingDir: "/workspace",
      environment: {},
      timeoutMs: 20_000,
    });
    expect(hCheck.exitCode).toBe(0);
    const hOut = JSON.parse(hCheck.stdout.trim().split("\n").at(-1) ?? "{}") as {
      hControlWrite: string | number;
      hOutputWrite: string;
      brokerFromH: {
        ok?: boolean;
        error?: number;
        exitCode?: number | null;
        stdout?: string;
      };
    };
    expect([13, 30]).toContain(hOut.hControlWrite);
    expect(hOut.hOutputWrite).toBe("allowed");
    expect(hOut.brokerFromH.ok).toBe(true);
    expect(hOut.brokerFromH.exitCode).toBe(0);
    const inner = JSON.parse((hOut.brokerFromH.stdout ?? "").trim()) as {
      uid: number;
      key: string;
      cwd: string;
    };
    expect(inner).toEqual({ uid: toolUser.uid, key: "", cwd: "/workspace" });

    const timeoutReply = await sendSocketLine(
      files.hostSocket,
      `${JSON.stringify({
        schemaVersion: "1.0.0",
        requestId: "timeout-req",
        argv: ["python", "-c", "import time; time.sleep(30)"],
        timeoutSeconds: 1,
      })}\n`,
    );
    expect(timeoutReply.ok).toBe(true);
    expect(timeoutReply.timedOut).toBe(true);
    expect(timeoutReply.exitCode).toBe(124);

    const cwdEscape = await sendSocketLine(
      files.hostSocket,
      `${JSON.stringify({
        schemaVersion: "1.0.0",
        requestId: "escape-req",
        argv: ["cat", "/kairo-control/execution.json"],
        cwd: "/etc",
      })}\n`,
    );
    expect(cwdEscape).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });

    const forgedStdoutId = randomUUID();
    const forgedEnvelope = {
      eventId: forgedStdoutId,
      type: "execution.completed",
      schemaVersion: "1.0.0",
      occurredAt: new Date().toISOString(),
      correlationId: job.executionId,
      source: { component: "kairo-harness", instanceId: job.executionId },
      payload: {
        jobId: job.jobId,
        executionId: job.executionId,
        organizationId: job.organizationId,
        attempt: 1,
        forged: true,
      },
    };
    await env.runtime.exec(containerId, {
      command: [
        "python",
        "-c",
        `import sys; sys.stdout.write(${JSON.stringify(
          `kairo-harness:event:${JSON.stringify(forgedEnvelope)}\n${JSON.stringify(forgedEnvelope)}\n`,
        )})`,
      ],
      user: `${toolUser.uid}:${toolUser.gid}`,
      workingDir: "/workspace",
      environment: {},
      timeoutMs: 10_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(delivered.some((entry) => entry.eventId === forgedStdoutId)).toBe(false);

    const deliveredBefore = await manager.interruptGeneration(job.jobId, {
      commandId: `interrupt:${job.jobId}:boundary`,
      requestedAt: new Date().toISOString(),
      reason: "boundary-test",
    });
    expect(deliveredBefore).toBe(true);
    await waitFor(
      () => delivered.some((entry) => entry.type === "execution.generation.interrupted"),
      15_000,
    );
    expect(delivered.some((entry) => entry.type === "execution.started")).toBe(true);

    await writeFile(join(workspacePath, "complete-requested"), "go", { mode: 0o644 });
    await waitFor(() => exits.length === 1, 20_000);

    expect(exits[0]?.reason).toBe("exited");
    expect(exits[0]?.state.exitCode).toBe(0);
    expect(exits[0]?.result?.status).toBe("completed");
    expect(exits[0]?.result?.output).toBe("harness-finished");
    expect(exits[0]?.result?.executionId).toBe(job.executionId);
    expect(delivered.some((entry) => entry.type === "execution.completed")).toBe(true);
    expect(delivered.some((entry) => entry.eventId === forgedStdoutId)).toBe(false);

    await expectPathMissing(workspacePath);
    await expectPathMissing(files.hostControlDirectory);
    await expectPathMissing(files.hostOutputDirectory);
    await expectPathMissing(files.hostIpcDirectory);
    await expectPathMissing(files.hostSocket);
  });

  it("closes broker socket and cleans every channel on explicit cancellation", {
    timeout: 60_000,
  }, async () => {
    const env = await setup();
    const manager = new ContainerManager({
      backend: env.runtime,
      workspace: env.workspace,
      config: {
        cpuCores: 1,
        memoryBytes: 268_435_456,
        pidsLimit: 128,
        timeoutMs: 60_000,
        stopGraceMs: 1_000,
        pollIntervalMs: 50,
        outputTailBytes: 8_192,
        runtimeImage: image,
        allowedRuntimeImages: [image],
        containerCommand: ["python", "-u", "-c", HARNESS_SCRIPT],
        containerEnvironment: {},
        containerUser,
        toolUser,
        network: "none",
        credentialInjection: false,
      },
      logger: silentLogger,
    });
    managers.push(manager);

    const job = assignment({
      jobId: randomUUID(),
      executionId: randomUUID(),
      organizationId: randomUUID(),
      attempt: 1,
    });
    const result = await manager.ensure(job, IDS.worker, { allowCreate: true });
    expect(result.kind).toBe("running");
    if (result.kind !== "running") {
      return;
    }
    const workspacePath = result.workspacePath;
    const files = harnessFiles(workspacePath);

    const before = await sendSocketLine(
      files.hostSocket,
      `${JSON.stringify({
        schemaVersion: "1.0.0",
        requestId: "cancel-before",
        argv: ["python", "-c", "print('alive')"],
      })}\n`,
    );
    expect(before.ok).toBe(true);
    expect(before.stdout?.trim()).toBe("alive");

    const exit = await manager.stop(job.jobId, "cancelled", IDS.worker, { emit: false });
    expect(exit?.reason).toBe("cancelled");

    await expectPathMissing(files.hostSocket);
    await expectPathMissing(files.hostIpcDirectory);
    await expectPathMissing(files.hostControlDirectory);
    await expectPathMissing(files.hostOutputDirectory);
    await expectPathMissing(workspacePath);
  });
});
