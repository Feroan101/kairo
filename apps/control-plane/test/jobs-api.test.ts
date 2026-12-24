import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { validAgentConfiguration } from "./helpers/agent-configuration.ts";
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

interface AgentResponse {
  id: string;
}

interface ExecutionResponse {
  id: string;
}

interface JobResponse {
  id: string;
  organizationId: string;
  executionId: string;
  agentId: string;
  status: string;
  requiredCapabilities: { runtime?: string; labels?: Record<string, string> };
  workerId: string | null;
  leaseId: string | null;
  attempt: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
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
    payload: { name: "Jobs API Org" },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as OrganizationResponse;
}

async function createAgent(token: string, organizationId: string): Promise<AgentResponse> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/agents`,
    headers: auth(token),
    payload: { name: "Jobs API Agent", configuration: validAgentConfiguration() },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as AgentResponse;
}

async function createExecution(
  token: string,
  organizationId: string,
  agentId: string,
): Promise<ExecutionResponse> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/executions`,
    headers: auth(token),
    payload: {
      agentId,
      task: "Coordinate this execution",
      requiredCapabilities: { runtime: "docker", labels: { pool: "test" } },
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ExecutionResponse;
}

describe("jobs API", () => {
  it("lists and reads durable jobs with organization boundaries", async () => {
    const owner = await setupUser("jobs-api-owner");
    const outsider = await setupUser("jobs-api-outsider");
    const organization = await createOrganization(owner.token);
    const foreignOrganization = await createOrganization(outsider.token);
    const agent = await createAgent(owner.token, organization.id);
    const execution = await createExecution(owner.token, organization.id, agent.id);

    await expect(
      server().inject({
        method: "GET",
        url: `/v1/organizations/${organization.id}/jobs`,
      }),
    ).resolves.toMatchObject({ statusCode: 401 });

    const listed = await server().inject({
      method: "GET",
      url: `/v1/organizations/${organization.id}/jobs`,
      headers: auth(owner.token),
    });
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as { jobs: JobResponse[] };
    expect(body.jobs).toHaveLength(1);
    const [job] = body.jobs;
    if (!job) throw new Error("Expected a job");
    expect(job).toMatchObject({
      organizationId: organization.id,
      executionId: execution.id,
      agentId: agent.id,
      status: "queued",
      requiredCapabilities: { runtime: "docker", labels: { pool: "test" } },
      workerId: null,
      leaseId: null,
      attempt: 0,
      maxAttempts: 3,
    });

    const detail = await server().inject({
      method: "GET",
      url: `/v1/organizations/${organization.id}/jobs/${job.id}`,
      headers: auth(owner.token),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ id: job.id, executionId: execution.id });

    await expect(
      server().inject({
        method: "GET",
        url: `/v1/organizations/${organization.id}/jobs`,
        headers: auth(outsider.token),
      }),
    ).resolves.toMatchObject({ statusCode: 404 });

    await expect(
      server().inject({
        method: "GET",
        url: `/v1/organizations/${foreignOrganization.id}/jobs/${job.id}`,
        headers: auth(outsider.token),
      }),
    ).resolves.toMatchObject({ statusCode: 404 });

    await expect(
      server().inject({
        method: "GET",
        url: `/v1/organizations/${organization.id}/jobs/${randomUUID()}`,
        headers: auth(owner.token),
      }),
    ).resolves.toMatchObject({ statusCode: 404 });
  });
});
