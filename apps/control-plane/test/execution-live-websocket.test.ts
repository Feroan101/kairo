import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp } from "../src/app.ts";
import { EXECUTION_LIVE_SUBPROTOCOL } from "../src/executions/live.ts";
import { validAgentConfiguration } from "./helpers/agent-configuration.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/database.ts";

interface TrackedSocket {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  waiters: Array<{
    predicate: (message: Record<string, unknown>) => boolean;
    resolve: (message: Record<string, unknown>) => void;
  }>;
  closed: Promise<{ code: number; reason: string }>;
}

let testDatabase: TestDatabase | undefined;
let app: FastifyInstance | undefined;
let baseWsUrl = "";
const clients = new Set<WebSocket>();

beforeAll(async () => {
  testDatabase = await createTestDatabase();
  app = await createApp(testDatabase.database, {
    logger: false,
    serverConfig: {
      host: "127.0.0.1",
      port: 3000,
      sessionTtlSeconds: 3600,
      logLevel: "silent",
      webOrigin: "http://127.0.0.1:5173",
    },
    workerHeartbeatIntervalSeconds: 1,
    workerHeartbeatTimeoutSeconds: 30,
    workerStaleCheckIntervalMs: 60_000,
    jobLeaseDurationSeconds: 30,
    executionLivePollIntervalMs: 200,
    executionLiveHeartbeatIntervalMs: 300,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") {
    throw new Error("Control-plane did not expose a TCP address");
  }
  baseWsUrl = `ws://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  for (const socket of clients) {
    socket.removeAllListeners();
    socket.terminate();
  }
  clients.clear();
  await app?.close();
  await testDatabase?.dispose();
});

function server(): FastifyInstance {
  if (!app) throw new Error("Control-plane application has not been created");
  return app;
}

function database() {
  if (!testDatabase) throw new Error("Test database has not been created");
  return testDatabase.database;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function setupUser(
  prefix: string,
  target: FastifyInstance = server(),
): Promise<{ user: { id: string }; token: string }> {
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
  const password = "correct horse battery staple";
  const registered = await target.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password },
  });
  expect(registered.statusCode).toBe(201);
  const loggedIn = await target.inject({
    method: "POST",
    url: "/v1/auth/login",
    payload: { email, password },
  });
  expect(loggedIn.statusCode).toBe(200);
  return {
    user: registered.json() as { id: string },
    token: (loggedIn.json() as { token: string }).token,
  };
}

async function setupExecutionOrg(target: FastifyInstance = server()) {
  const owner = await setupUser("live-owner", target);
  const outsider = await setupUser("live-outsider", target);
  const orgResponse = await target.inject({
    method: "POST",
    url: "/v1/organizations",
    headers: auth(owner.token),
    payload: { name: `Live Org ${randomUUID().slice(0, 8)}` },
  });
  expect(orgResponse.statusCode).toBe(201);
  const organization = orgResponse.json() as { id: string };

  const agentResponse = await target.inject({
    method: "POST",
    url: `/v1/organizations/${organization.id}/agents`,
    headers: auth(owner.token),
    payload: { name: "Live Agent", configuration: validAgentConfiguration() },
  });
  expect(agentResponse.statusCode).toBe(201);
  const agent = agentResponse.json() as { id: string };

  const workerResponse = await target.inject({
    method: "POST",
    url: `/v1/organizations/${organization.id}/workers`,
    headers: auth(owner.token),
    payload: {
      name: `worker-${randomUUID().slice(0, 8)}`,
      capabilities: { runtime: "docker", maxConcurrentExecutions: 16 },
    },
  });
  expect(workerResponse.statusCode).toBe(201);
  const worker = workerResponse.json() as { worker: { id: string }; token: string };

  return { owner, outsider, organization, agent, worker };
}

async function createExecution(
  token: string,
  organizationId: string,
  agentId: string,
  target: FastifyInstance = server(),
): Promise<{ id: string; status: string }> {
  const response = await target.inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/executions`,
    headers: auth(token),
    payload: { agentId, task: "Inspect live execution streaming" },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as { id: string; status: string };
}

function liveUrl(organizationId: string, executionId: string): string {
  return `${baseWsUrl}/v1/organizations/${organizationId}/executions/${executionId}/live`;
}

function openSocket(
  url: string,
  options: { token?: string; useSubprotocol?: boolean } = {},
): Promise<TrackedSocket> {
  const protocols =
    options.useSubprotocol && options.token
      ? [EXECUTION_LIVE_SUBPROTOCOL, options.token]
      : undefined;
  const socket = new WebSocket(url, protocols, {
    headers: !options.useSubprotocol && options.token ? auth(options.token) : undefined,
  });
  clients.add(socket);

  return new Promise((resolve, reject) => {
    const tracked: TrackedSocket = {
      socket,
      messages: [],
      waiters: [],
      closed: new Promise((resolveClose) => {
        socket.once("close", (code, reason) => {
          resolveClose({ code, reason: reason.toString("utf8") });
        });
      }),
    };

    socket.on("message", (data) => {
      const parsed = JSON.parse(data.toString()) as Record<string, unknown>;
      tracked.messages.push(parsed);
      for (const waiter of [...tracked.waiters]) {
        if (waiter.predicate(parsed)) {
          tracked.waiters = tracked.waiters.filter((entry) => entry !== waiter);
          const index = tracked.messages.indexOf(parsed);
          if (index >= 0) tracked.messages.splice(index, 1);
          waiter.resolve(parsed);
        }
      }
    });

    const timer = setTimeout(() => {
      reject(new Error("Timed out opening WebSocket"));
    }, 5000);
    socket.once("open", () => {
      clearTimeout(timer);
      resolve(tracked);
    });
    socket.once("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      response.resume();
      socket.terminate();
      reject(new Error(`Unexpected HTTP response ${response.statusCode}`));
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function connectRejected(
  url: string,
  options: { token?: string; protocols?: string[] },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options.protocols, {
      headers: options.token && !options.protocols ? auth(options.token) : undefined,
    });
    socket.on("error", () => undefined);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error("Timed out waiting for rejected WebSocket upgrade"));
    }, 5000);
    socket.once("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      response.resume();
      socket.terminate();
      resolve(response.statusCode ?? 0);
    });
    socket.once("open", () => {
      clearTimeout(timer);
      socket.terminate();
      reject(new Error("WebSocket unexpectedly opened"));
    });
  });
}

function waitForMessage(
  client: TrackedSocket,
  predicate: (message: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const index = client.messages.findIndex(predicate);
  if (index >= 0) {
    const [found] = client.messages.splice(index, 1);
    if (found) return Promise.resolve(found);
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      predicate,
      resolve: (message: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(message);
      },
    };
    const timer = setTimeout(() => {
      client.waiters = client.waiters.filter((entry) => entry !== waiter);
      reject(
        new Error(
          `Timed out waiting for live message; pending types: ${client.messages
            .map((message) => String(message.type))
            .join(", ")}`,
        ),
      );
    }, timeoutMs);
    client.waiters.push(waiter);
  });
}

function sendWorkerMessage(
  socket: WebSocket,
  type: string,
  payload: Record<string, unknown>,
): void {
  socket.send(
    JSON.stringify({
      messageId: randomUUID(),
      type,
      schemaVersion: "1.0.0",
      createdAt: new Date().toISOString(),
      payload,
    }),
  );
}

function harnessEvent(
  executionId: string,
  type: string,
  payload: Record<string, unknown>,
  eventId: string = randomUUID(),
): Record<string, unknown> {
  return {
    eventId,
    type,
    schemaVersion: "1.0.0",
    occurredAt: new Date().toISOString(),
    correlationId: executionId,
    source: { component: "kairo-harness", instanceId: executionId },
    payload,
  };
}

async function connectClaimedWorker(
  worker: { token: string },
  organizationId: string,
  executionId: string,
): Promise<{ workerSocket: TrackedSocket; jobId: string; leaseId: string }> {
  const workerSocket = await openSocket(`${baseWsUrl}/v1/workers/connect`, {
    token: worker.token,
  });
  await waitForMessage(workerSocket, (message) => message.type === "worker.registered");
  const available = await waitForMessage(
    workerSocket,
    (message) =>
      message.type === "worker.job.available" &&
      (message.payload as { executionId?: string; organizationId?: string }).executionId ===
        executionId &&
      (message.payload as { organizationId?: string }).organizationId === organizationId,
  );
  const jobId = (available.payload as { jobId: string }).jobId;
  sendWorkerMessage(workerSocket.socket, "worker.job.claim", { jobId });
  const claimed = await waitForMessage(
    workerSocket,
    (message) => message.type === "worker.job.claimed",
  );
  const leaseId = (claimed.payload as { leaseId: string }).leaseId;
  return { workerSocket, jobId, leaseId };
}

function closeQuietly(client: TrackedSocket): void {
  client.socket.removeAllListeners("message");
  client.socket.close(1000);
  clients.delete(client.socket);
  client.socket.terminate();
}

describe("execution live WebSocket", () => {
  it("rejects unauthenticated, cross-organization, and unknown execution upgrades", async () => {
    const { owner, outsider, organization, agent } = await setupExecutionOrg();
    const execution = await createExecution(owner.token, organization.id, agent.id);
    const url = liveUrl(organization.id, execution.id);

    expect(await connectRejected(url, {})).toBe(401);
    expect(await connectRejected(url, { token: "invalid-token" })).toBe(401);
    expect(await connectRejected(url, { protocols: [EXECUTION_LIVE_SUBPROTOCOL, "bad"] })).toBe(
      401,
    );
    expect(await connectRejected(url, { token: outsider.token })).toBe(404);
    expect(
      await connectRejected(liveUrl(organization.id, randomUUID()), { token: owner.token }),
    ).toBe(404);
    expect(
      await connectRejected(
        `${baseWsUrl}/v1/organizations/${organization.id}/executions/not-a-uuid/live`,
        { token: owner.token },
      ),
    ).toBe(400);
  });

  it("authenticates browser-style subprotocols without echoing the session token", async () => {
    const { owner, organization, agent } = await setupExecutionOrg();
    const execution = await createExecution(owner.token, organization.id, agent.id);

    const client = await openSocket(liveUrl(organization.id, execution.id), {
      token: owner.token,
      useSubprotocol: true,
    });
    expect(client.socket.protocol).toBe(EXECUTION_LIVE_SUBPROTOCOL);

    const snapshot = await waitForMessage(client, (message) => message.type === "snapshot");
    expect(snapshot.execution).toMatchObject({ id: execution.id, status: "queued" });
    expect(snapshot.events).toEqual([]);

    client.socket.send(JSON.stringify({ type: "ping" }));
    const pong = await waitForMessage(client, (message) => message.type === "pong");
    expect(typeof pong.at).toBe("string");
    closeQuietly(client);
  });

  it("streams live harness events and execution status transitions after worker reports", async () => {
    const { owner, organization, agent, worker } = await setupExecutionOrg();
    const execution = await createExecution(owner.token, organization.id, agent.id);

    const live = await openSocket(liveUrl(organization.id, execution.id), {
      token: owner.token,
      useSubprotocol: true,
    });
    await waitForMessage(live, (message) => message.type === "snapshot");

    const { workerSocket, jobId, leaseId } = await connectClaimedWorker(
      worker,
      organization.id,
      execution.id,
    );

    const starting = await waitForMessage(
      live,
      (message) =>
        message.type === "execution" &&
        (message.execution as { status?: string }).status === "starting",
    );
    expect((starting.execution as { id: string }).id).toBe(execution.id);

    sendWorkerMessage(workerSocket.socket, "worker.job.running", { jobId, leaseId });
    await waitForMessage(workerSocket, (message) => message.type === "worker.job.updated");
    await waitForMessage(
      live,
      (message) =>
        message.type === "execution" &&
        (message.execution as { status?: string }).status === "running",
    );

    const toolEventId = randomUUID();
    sendWorkerMessage(workerSocket.socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: harnessEvent(
        execution.id,
        "tool.started",
        { toolCallId: "call-1", toolName: "run_command", arguments: { argv: ["ls", "-la"] } },
        toolEventId,
      ),
    });
    await waitForMessage(
      workerSocket,
      (message) =>
        message.type === "worker.execution.event.ack" &&
        (message.payload as { eventId?: string }).eventId === toolEventId,
    );

    const pushed = await waitForMessage(
      live,
      (message) =>
        message.type === "event" && (message.event as { eventId?: string }).eventId === toolEventId,
    );
    const pushedEvent = pushed.event as {
      type: string;
      occurredAt: string;
      receivedAt: string;
      payload: { arguments?: unknown };
    };
    expect(pushedEvent.type).toBe("tool.started");
    expect(pushedEvent.payload.arguments).toEqual({ argv: ["ls", "-la"] });
    expect(typeof pushedEvent.occurredAt).toBe("string");
    expect(typeof pushedEvent.receivedAt).toBe("string");

    sendWorkerMessage(workerSocket.socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: harnessEvent(execution.id, "execution.completed", { output: "All checks passed" }),
    });
    sendWorkerMessage(workerSocket.socket, "worker.job.completed", { jobId, leaseId });

    await waitForMessage(
      live,
      (message) =>
        message.type === "event" &&
        (message.event as { type?: string }).type === "execution.completed",
    );
    const completed = await waitForMessage(
      live,
      (message) =>
        message.type === "execution" &&
        (message.execution as { status?: string }).status === "completed",
    );
    expect((completed.execution as { finishedAt: string | null }).finishedAt).toBeTruthy();

    closeQuietly(live);
    closeQuietly(workerSocket);
  });

  it("suppresses duplicate event broadcasts and replays missed events from snapshot on reconnect", async () => {
    const { owner, organization, agent, worker } = await setupExecutionOrg();
    const execution = await createExecution(owner.token, organization.id, agent.id);

    const first = await openSocket(liveUrl(organization.id, execution.id), {
      token: owner.token,
    });
    await waitForMessage(first, (message) => message.type === "snapshot");

    const { workerSocket, jobId, leaseId } = await connectClaimedWorker(
      worker,
      organization.id,
      execution.id,
    );

    const duplicateId = randomUUID();
    const duplicateEnvelope = harnessEvent(
      execution.id,
      "model.requested",
      { model: "gpt-5" },
      duplicateId,
    );
    sendWorkerMessage(workerSocket.socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: duplicateEnvelope,
    });
    await waitForMessage(
      workerSocket,
      (message) =>
        message.type === "worker.execution.event.ack" &&
        (message.payload as { eventId?: string }).eventId === duplicateId,
    );
    sendWorkerMessage(workerSocket.socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: duplicateEnvelope,
    });
    await waitForMessage(
      workerSocket,
      (message) =>
        message.type === "worker.execution.event.ack" &&
        (message.payload as { eventId?: string }).eventId === duplicateId,
    );

    await waitForMessage(
      first,
      (message) =>
        message.type === "event" && (message.event as { eventId?: string }).eventId === duplicateId,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const extraCopies = first.messages.filter(
      (message) =>
        message.type === "event" && (message.event as { eventId?: string }).eventId === duplicateId,
    );
    expect(extraCopies).toHaveLength(0);

    closeQuietly(first);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const missedEventId = randomUUID();
    sendWorkerMessage(workerSocket.socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: harnessEvent(execution.id, "tool.started", { toolName: "missed" }, missedEventId),
    });
    await waitForMessage(
      workerSocket,
      (message) =>
        message.type === "worker.execution.event.ack" &&
        (message.payload as { eventId?: string }).eventId === missedEventId,
    );

    const reconnected = await openSocket(liveUrl(organization.id, execution.id), {
      token: owner.token,
      useSubprotocol: true,
    });
    const snapshot = await waitForMessage(reconnected, (message) => message.type === "snapshot");
    const eventIds = (snapshot.events as Array<{ eventId: string }>).map((event) => event.eventId);
    expect(eventIds).toContain(duplicateId);
    expect(eventIds).toContain(missedEventId);
    expect(eventIds.filter((id) => id === duplicateId)).toHaveLength(1);

    closeQuietly(reconnected);
    closeQuietly(workerSocket);
  });

  it("isolates event streams per execution within the same organization", async () => {
    const { owner, organization, agent, worker } = await setupExecutionOrg();
    const firstExecution = await createExecution(owner.token, organization.id, agent.id);
    const secondExecution = await createExecution(owner.token, organization.id, agent.id);

    const firstLive = await openSocket(liveUrl(organization.id, firstExecution.id), {
      token: owner.token,
    });
    await waitForMessage(firstLive, (message) => message.type === "snapshot");

    const { workerSocket, jobId, leaseId } = await connectClaimedWorker(
      worker,
      organization.id,
      secondExecution.id,
    );
    const secondEventId = randomUUID();
    sendWorkerMessage(workerSocket.socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: harnessEvent(
        secondExecution.id,
        "model.responded",
        { output: "other" },
        secondEventId,
      ),
    });
    await waitForMessage(
      workerSocket,
      (message) =>
        message.type === "worker.execution.event.ack" &&
        (message.payload as { eventId?: string }).eventId === secondEventId,
    );

    await new Promise((resolve) => setTimeout(resolve, 200));
    const leaked = firstLive.messages.filter(
      (message) =>
        message.type === "event" &&
        (message.event as { eventId?: string }).eventId === secondEventId,
    );
    expect(leaked).toHaveLength(0);
    expect(
      firstLive.messages.some(
        (message) =>
          message.type === "execution" &&
          (message.execution as { id?: string }).id === secondExecution.id,
      ),
    ).toBe(false);

    closeQuietly(firstLive);
    closeQuietly(workerSocket);
  });

  it("closes live connections and resolves shutdown cleanly on app close", async () => {
    const secondApp = await createApp(database(), {
      logger: false,
      serverConfig: {
        host: "127.0.0.1",
        port: 3000,
        sessionTtlSeconds: 3600,
        logLevel: "silent",
        webOrigin: "http://127.0.0.1:5173",
      },
      executionLivePollIntervalMs: 100,
      executionLiveHeartbeatIntervalMs: 100,
    });
    await secondApp.listen({ host: "127.0.0.1", port: 0 });
    const address = secondApp.server.address();
    if (!address || typeof address === "string") {
      throw new Error("Isolated control-plane did not expose a TCP address");
    }

    try {
      const { owner, organization, agent } = await setupExecutionOrg(secondApp);
      const execution = await createExecution(owner.token, organization.id, agent.id, secondApp);
      const client = await openSocket(
        `ws://127.0.0.1:${address.port}/v1/organizations/${organization.id}/executions/${execution.id}/live`,
        { token: owner.token, useSubprotocol: true },
      );
      await waitForMessage(client, (message) => message.type === "snapshot");

      await Promise.race([
        secondApp.close(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("app.close() timed out with live socket open")), 4000),
        ),
      ]);

      const closed = await Promise.race([
        client.closed,
        new Promise<{ code: number }>((resolve) => setTimeout(() => resolve({ code: 0 }), 2000)),
      ]);
      expect([1000, 1001, 1005]).toContain(closed.code);
      clients.delete(client.socket);
    } finally {
      await secondApp.close();
    }
  });
});
