import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { type RawData } from "ws";
import { createApp } from "../src/app.ts";
import { auditEvents, workers } from "../src/db/schema.ts";
import { getWorker, rotateWorkerCredential, type WorkerSummary } from "../src/workers/service.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/database.ts";

interface UserResponse {
  id: string;
  email: string;
}

interface LoginResponse {
  token: string;
}

interface OrganizationResponse {
  id: string;
}

interface WorkerCredentialResponse {
  worker: WorkerSummary;
  token: string;
}

interface ServerMessage {
  messageId: string;
  type: string;
  schemaVersion: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

let testDatabase: TestDatabase | undefined;
let app: FastifyInstance | undefined;
let socketUrl = "";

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
    workerHeartbeatTimeoutSeconds: 2,
    workerStaleCheckIntervalMs: 50,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") {
    throw new Error("Control-plane did not expose a TCP address");
  }
  socketUrl = `ws://127.0.0.1:${address.port}/v1/workers/connect`;
});

afterAll(async () => {
  await app?.close();
  await testDatabase?.dispose();
});

function server(): FastifyInstance {
  if (!app) throw new Error("Control-plane application has not been created");
  return app;
}

function database(): TestDatabase {
  if (!testDatabase) throw new Error("Test database has not been created");
  return testDatabase;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function setupUser(prefix: string): Promise<{ user: UserResponse; token: string }> {
  const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
  const registered = await server().inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "correct horse battery staple" },
  });
  expect(registered.statusCode).toBe(201);
  const loggedIn = await server().inject({
    method: "POST",
    url: "/v1/auth/login",
    payload: { email, password: "correct horse battery staple" },
  });
  expect(loggedIn.statusCode).toBe(200);
  return {
    user: registered.json() as UserResponse,
    token: (loggedIn.json() as LoginResponse).token,
  };
}

async function createOrganization(token: string): Promise<OrganizationResponse> {
  const response = await server().inject({
    method: "POST",
    url: "/v1/organizations",
    headers: auth(token),
    payload: { name: "Worker WebSocket Org" },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as OrganizationResponse;
}

async function registerWorker(
  token: string,
  organizationId: string,
): Promise<WorkerCredentialResponse> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/workers`,
    headers: auth(token),
    payload: { name: `worker-${randomUUID().slice(0, 8)}`, capabilities: { runtime: "docker" } },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as WorkerCredentialResponse;
}

function connect(token?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(
      socketUrl,
      token ? { headers: { authorization: `Bearer ${token}` } } : undefined,
    );
    socket.on("error", () => undefined);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error("Timed out opening worker WebSocket"));
    }, 4000);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("open", onOpen);
      socket.off("unexpected-response", onUnexpectedResponse);
      socket.off("error", onError);
    };
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onUnexpectedResponse = (
      _request: unknown,
      response: { statusCode?: number; resume(): void },
    ) => {
      cleanup();
      response.resume();
      socket.terminate();
      reject(new Error(`Worker WebSocket rejected with HTTP ${response.statusCode}`));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };

    socket.once("open", onOpen);
    socket.once("unexpected-response", onUnexpectedResponse);
    socket.once("error", onError);
  });
}

function expectRejectedStatus(token?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(
      socketUrl,
      token ? { headers: { authorization: `Bearer ${token}` } } : undefined,
    );
    socket.on("error", () => undefined);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error("Timed out waiting for a rejected worker WebSocket"));
    }, 4000);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("unexpected-response", onUnexpectedResponse);
      socket.off("open", onOpen);
      socket.off("error", onError);
    };
    const onUnexpectedResponse = (
      _request: unknown,
      response: { statusCode?: number; resume(): void },
    ) => {
      cleanup();
      response.resume();
      socket.terminate();
      resolve(response.statusCode ?? 0);
    };
    const onOpen = () => {
      cleanup();
      socket.close();
      reject(new Error("Worker WebSocket unexpectedly opened"));
    };
    const onError = () => undefined;

    socket.once("unexpected-response", onUnexpectedResponse);
    socket.once("open", onOpen);
    socket.once("error", onError);
  });
}

function nextMessage(socket: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for a worker message"));
    }, 4000);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      socket.off("close", onClose);
    };
    const onMessage = (data: RawData) => {
      cleanup();
      resolve(JSON.parse(data.toString()) as ServerMessage);
    };
    const onClose = (code: number) => {
      cleanup();
      reject(new Error(`Worker socket closed before a message arrived (code ${code})`));
    };

    socket.once("message", onMessage);
    socket.once("close", onClose);
  });
}

function nextClose(socket: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for the worker socket to close"));
    }, 6000);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("close", onClose);
    };
    const onClose = (code: number, reason: Buffer) => {
      cleanup();
      resolve({ code, reason: reason.toString("utf8") });
    };

    socket.once("close", onClose);
  });
}

function sendHeartbeat(socket: WebSocket, override: Record<string, unknown> = {}): void {
  socket.send(
    JSON.stringify({
      messageId: randomUUID(),
      type: "worker.heartbeat",
      schemaVersion: "1.0.0",
      createdAt: new Date().toISOString(),
      payload: { status: "healthy", activeExecutions: 0, ...override },
    }),
  );
}

async function waitFor<T>(read: () => Promise<T>, predicate: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 6000;
  let value = await read();
  while (!predicate(value)) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for worker state");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    value = await read();
  }
  return value;
}

function readWorker(organizationId: string, workerId: string): Promise<WorkerSummary | undefined> {
  return getWorker(database().database, organizationId, workerId);
}

describe("worker WebSocket protocol", () => {
  it("authenticates outbound connections, registers workers, and records heartbeats", async () => {
    const owner = await setupUser("worker-ws-heartbeat");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    const socket = await connect(created.token);
    const registered = await nextMessage(socket);
    expect(registered).toMatchObject({
      type: "worker.registered",
      schemaVersion: "1.0.0",
      payload: {
        workerId: created.worker.id,
        organizationId: organization.id,
        heartbeatIntervalSeconds: 1,
        heartbeatTimeoutSeconds: 2,
      },
    });

    const online = await readWorker(organization.id, created.worker.id);
    expect(online?.status).toBe("online");
    expect(online?.connectedAt).toBeInstanceOf(Date);
    expect(online?.lastHeartbeatAt).toBeInstanceOf(Date);

    sendHeartbeat(socket, {
      status: "degraded",
      activeExecutions: 2,
      capabilities: { runtime: "docker", runtimeVersion: "27.0", cpuCount: 4 },
    });
    const ack = await nextMessage(socket);
    expect(ack.type).toBe("worker.heartbeat.ack");
    expect(ack.payload).toMatchObject({
      workerId: created.worker.id,
      heartbeatTimeoutSeconds: 2,
    });

    const heartbeat = await readWorker(organization.id, created.worker.id);
    expect(heartbeat).toMatchObject({
      status: "online",
      health: "degraded",
      activeExecutions: 2,
      capabilities: { runtime: "docker", runtimeVersion: "27.0", cpuCount: 4 },
    });

    socket.close(1000, "done");
    const offline = await waitFor(
      () => readWorker(organization.id, created.worker.id),
      (worker) => worker?.status === "offline",
    );
    expect(offline).toMatchObject({ health: "unknown", activeExecutions: 0 });
    const [row] = await database()
      .database.db.select()
      .from(workers)
      .where(eq(workers.id, created.worker.id));
    expect(row?.connectionId).toBeNull();
  });

  it("rejects missing, invalid, disabled, and stale credentials", async () => {
    const owner = await setupUser("worker-ws-auth");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    await expect(expectRejectedStatus()).resolves.toBe(401);
    await expect(expectRejectedStatus("not-a-valid-token")).resolves.toBe(401);
    await expect(expectRejectedStatus("A".repeat(43))).resolves.toBe(401);

    const disabled = await server().inject({
      method: "PATCH",
      url: `/v1/organizations/${organization.id}/workers/${created.worker.id}`,
      headers: auth(owner.token),
      payload: { enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    await expect(expectRejectedStatus(created.token)).resolves.toBe(403);
  });

  it("rotates credentials and closes the connection that used the old token", async () => {
    const owner = await setupUser("worker-ws-rotate");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    const socket = await connect(created.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");
    const closed = nextClose(socket);

    const rotated = await server().inject({
      method: "POST",
      url: `/v1/organizations/${organization.id}/workers/${created.worker.id}/credential`,
      headers: auth(owner.token),
    });
    expect(rotated.statusCode).toBe(200);
    const rotatedBody = rotated.json() as WorkerCredentialResponse;

    await expect(closed).resolves.toMatchObject({ code: 4401 });
    await expect(expectRejectedStatus(created.token)).resolves.toBe(401);

    const replacement = await connect(rotatedBody.token);
    expect((await nextMessage(replacement)).type).toBe("worker.registered");
    replacement.close();
  });

  it("replaces an existing worker connection without taking the worker offline", async () => {
    const owner = await setupUser("worker-ws-replace");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    const first = await connect(created.token);
    expect((await nextMessage(first)).type).toBe("worker.registered");
    const firstClosed = nextClose(first);

    const second = await connect(created.token);
    expect((await nextMessage(second)).type).toBe("worker.registered");
    await expect(firstClosed).resolves.toMatchObject({ code: 4409 });

    const worker = await readWorker(organization.id, created.worker.id);
    expect(worker?.status).toBe("online");

    const replacementAudits = await waitFor(
      () =>
        database()
          .database.db.select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.action, "worker.connection_replaced"),
              eq(auditEvents.targetId, created.worker.id),
            ),
          ),
      (rows) => rows.length > 0,
    );
    expect(replacementAudits).toHaveLength(1);
    second.close();
  });

  it("invalidates a local connection when another instance rotates its credential", async () => {
    const owner = await setupUser("worker-ws-cross-instance");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    const socket = await connect(created.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");
    sendHeartbeat(socket);
    expect((await nextMessage(socket)).type).toBe("worker.heartbeat.ack");

    const closed = nextClose(socket);
    const rotated = await rotateWorkerCredential(database().database, {
      organizationId: organization.id,
      workerId: created.worker.id,
      actorUserId: owner.user.id,
    });
    expect(rotated).toBeDefined();

    sendHeartbeat(socket);
    await expect(closed).resolves.toMatchObject({ code: 4403 });
    const worker = await waitFor(
      () => readWorker(organization.id, created.worker.id),
      (current) => current?.status === "offline",
    );
    expect(worker).toMatchObject({ health: "unknown", activeExecutions: 0 });
  });

  it("closes connections that stop sending heartbeats and marks them offline", async () => {
    const owner = await setupUser("worker-ws-stale");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    const socket = await connect(created.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");
    const closed = nextClose(socket);

    await expect(closed).resolves.toMatchObject({ code: 4408 });
    const stale = await waitFor(
      () => readWorker(organization.id, created.worker.id),
      (worker) => worker?.status === "offline",
    );
    expect(stale?.health).toBe("unknown");
  });

  it("rejects malformed protocol messages and marks the worker offline", async () => {
    const owner = await setupUser("worker-ws-malformed");
    const organization = await createOrganization(owner.token);
    const created = await registerWorker(owner.token, organization.id);

    const socket = await connect(created.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");
    const closed = nextClose(socket);
    const error = nextMessage(socket);

    socket.send("not-json");
    await expect(error).resolves.toMatchObject({
      type: "worker.error",
      payload: { code: "INVALID_MESSAGE" },
    });
    await expect(closed).resolves.toMatchObject({ code: 4400 });

    await waitFor(
      () => readWorker(organization.id, created.worker.id),
      (worker) => worker?.status === "offline",
    );
  });
});
