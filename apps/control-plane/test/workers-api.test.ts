import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { workers } from "../src/db/schema.ts";
import { hashWorkerToken } from "../src/workers/credentials.ts";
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

interface WorkerResponse {
  id: string;
  organizationId: string;
  name: string;
  status: "pending" | "online" | "offline" | "disabled";
  health: "unknown" | "healthy" | "degraded";
  capabilities: Record<string, unknown>;
  activeExecutions: number;
  lastHeartbeatAt: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface WorkerCredentialResponse {
  worker: WorkerResponse;
  token: string;
}

let testDatabase: TestDatabase | undefined;
let app: FastifyInstance | undefined;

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
  });
  await app.ready();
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

function workersUrl(organizationId: string, workerId?: string): string {
  const base = `/v1/organizations/${organizationId}/workers`;
  return workerId ? `${base}/${workerId}` : base;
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
    payload: { name: "Worker API Org" },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as OrganizationResponse;
}

async function addMember(
  token: string,
  organizationId: string,
  email: string,
  role: "admin" | "member",
): Promise<void> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/members`,
    headers: auth(token),
    payload: { email, role },
  });
  expect(response.statusCode).toBe(201);
}

async function registerWorker(
  token: string,
  organizationId: string,
  overrides: Record<string, unknown> = {},
): Promise<WorkerCredentialResponse> {
  const response = await server().inject({
    method: "POST",
    url: workersUrl(organizationId),
    headers: auth(token),
    payload: { name: `worker-${randomUUID().slice(0, 8)}`, ...overrides },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as WorkerCredentialResponse;
}

describe("worker registration API", () => {
  it("registers a worker, returns its credential once, and never stores plaintext", async () => {
    const owner = await setupUser("worker-api-owner");
    const organization = await createOrganization(owner.token);

    const created = await registerWorker(owner.token, organization.id, {
      name: "  primary-worker  ",
      capabilities: { runtime: "docker", cpuCount: 4, labels: { pool: "default" } },
    });

    expect(created.token).toHaveLength(43);
    expect(created.worker).toMatchObject({
      organizationId: organization.id,
      name: "primary-worker",
      status: "pending",
      health: "unknown",
      capabilities: { runtime: "docker", cpuCount: 4, labels: { pool: "default" } },
      activeExecutions: 0,
      lastHeartbeatAt: null,
      connectedAt: null,
      disconnectedAt: null,
    });
    expect(created.worker).not.toHaveProperty("token");
    expect(created.worker).not.toHaveProperty("tokenHash");

    const rows = await database()
      .database.db.select()
      .from(workers)
      .where(eq(workers.id, created.worker.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashWorkerToken(created.token));
    expect(rows[0]?.tokenHash).not.toBe(created.token);
    expect(JSON.stringify(rows[0])).not.toContain(created.token);

    const list = await server().inject({
      method: "GET",
      url: workersUrl(organization.id),
      headers: auth(owner.token),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({ workers: [created.worker] });

    const read = await server().inject({
      method: "GET",
      url: workersUrl(organization.id, created.worker.id),
      headers: auth(owner.token),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(created.worker);
  });

  it("enforces organization boundaries and administrative roles", async () => {
    const owner = await setupUser("worker-api-owner");
    const member = await setupUser("worker-api-member");
    const outsider = await setupUser("worker-api-outsider");
    const organization = await createOrganization(owner.token);
    await addMember(owner.token, organization.id, member.user.email, "member");
    await createOrganization(owner.token);

    const created = await registerWorker(owner.token, organization.id);

    const memberCreate = await server().inject({
      method: "POST",
      url: workersUrl(organization.id),
      headers: auth(member.token),
      payload: { name: "member-worker" },
    });
    expect(memberCreate.statusCode).toBe(403);

    const memberList = await server().inject({
      method: "GET",
      url: workersUrl(organization.id),
      headers: auth(member.token),
    });
    expect(memberList.statusCode).toBe(200);

    const outsiderList = await server().inject({
      method: "GET",
      url: workersUrl(organization.id),
      headers: auth(outsider.token),
    });
    expect(outsiderList.statusCode).toBe(404);

    const outsiderRead = await server().inject({
      method: "GET",
      url: workersUrl(organization.id, created.worker.id),
      headers: auth(outsider.token),
    });
    expect(outsiderRead.statusCode).toBe(404);

    const memberRotate = await server().inject({
      method: "POST",
      url: `${workersUrl(organization.id, created.worker.id)}/credential`,
      headers: auth(member.token),
    });
    expect(memberRotate.statusCode).toBe(403);

    const memberDisable = await server().inject({
      method: "PATCH",
      url: workersUrl(organization.id, created.worker.id),
      headers: auth(member.token),
      payload: { enabled: false },
    });
    expect(memberDisable.statusCode).toBe(403);

    const unauthenticated = await server().inject({
      method: "GET",
      url: workersUrl(organization.id),
    });
    expect(unauthenticated.statusCode).toBe(401);
  });

  it("validates registrations and rejects duplicate names", async () => {
    const owner = await setupUser("worker-api-validation");
    const organization = await createOrganization(owner.token);

    const emptyName = await server().inject({
      method: "POST",
      url: workersUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "" },
    });
    expect(emptyName.statusCode).toBe(400);

    const unknownField = await server().inject({
      method: "POST",
      url: workersUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "worker", token: "secret" },
    });
    expect(unknownField.statusCode).toBe(400);

    const secretCapability = await server().inject({
      method: "POST",
      url: workersUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "worker", capabilities: { runtime: "docker", token: "secret" } },
    });
    expect(secretCapability.statusCode).toBe(400);

    await registerWorker(owner.token, organization.id, { name: "duplicate" });
    const duplicate = await server().inject({
      method: "POST",
      url: workersUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "duplicate" },
    });
    expect(duplicate.statusCode).toBe(409);
  });

  it("rejects malformed organization and worker identifiers", async () => {
    const owner = await setupUser("worker-api-identifiers");
    const organization = await createOrganization(owner.token);

    const invalidOrganization = await server().inject({
      method: "GET",
      url: workersUrl("not-a-uuid"),
      headers: auth(owner.token),
    });
    expect(invalidOrganization.statusCode).toBe(400);

    const invalidWorker = await server().inject({
      method: "GET",
      url: workersUrl(organization.id, "not-a-uuid"),
      headers: auth(owner.token),
    });
    expect(invalidWorker.statusCode).toBe(400);

    const invalidCredential = await server().inject({
      method: "POST",
      url: `${workersUrl(organization.id, "not-a-uuid")}/credential`,
      headers: auth(owner.token),
    });
    expect(invalidCredential.statusCode).toBe(400);
  });

  it("rotates credentials and tracks enablement state", async () => {
    const owner = await setupUser("worker-api-lifecycle");
    const admin = await setupUser("worker-api-lifecycle-admin");
    const organization = await createOrganization(owner.token);
    await addMember(owner.token, organization.id, admin.user.email, "admin");
    const created = await registerWorker(owner.token, organization.id);

    const rotated = await server().inject({
      method: "POST",
      url: `${workersUrl(organization.id, created.worker.id)}/credential`,
      headers: auth(admin.token),
    });
    expect(rotated.statusCode).toBe(200);
    const rotatedBody = rotated.json() as WorkerCredentialResponse;
    expect(rotatedBody.token).toHaveLength(43);
    expect(rotatedBody.token).not.toBe(created.token);
    expect(rotatedBody.worker).toMatchObject({
      id: created.worker.id,
      organizationId: created.worker.organizationId,
      name: created.worker.name,
      status: created.worker.status,
      capabilities: created.worker.capabilities,
    });

    const rows = await database()
      .database.db.select()
      .from(workers)
      .where(eq(workers.id, created.worker.id));
    expect(rows[0]?.tokenHash).toBe(hashWorkerToken(rotatedBody.token));
    expect(rows[0]?.tokenHash).not.toBe(hashWorkerToken(created.token));

    const disabled = await server().inject({
      method: "PATCH",
      url: workersUrl(organization.id, created.worker.id),
      headers: auth(admin.token),
      payload: { enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect((disabled.json() as WorkerResponse).status).toBe("disabled");

    const enabled = await server().inject({
      method: "PATCH",
      url: workersUrl(organization.id, created.worker.id),
      headers: auth(admin.token),
      payload: { enabled: true },
    });
    expect(enabled.statusCode).toBe(200);
    expect((enabled.json() as WorkerResponse).status).toBe("offline");

    const invalidUpdate = await server().inject({
      method: "PATCH",
      url: workersUrl(organization.id, created.worker.id),
      headers: auth(admin.token),
      payload: {},
    });
    expect(invalidUpdate.statusCode).toBe(400);
  });
});
