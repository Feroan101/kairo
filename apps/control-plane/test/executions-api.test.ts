import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { jobs, workers } from "../src/db/schema.ts";
import { transitionExecution } from "../src/executions/service.ts";
import { claimJob, getJobForExecution } from "../src/jobs/service.ts";
import { createWorker } from "../src/workers/service.ts";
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
  organizationId: string;
  agentId: string;
  requestedByUserId: string | null;
  status:
    | "queued"
    | "analysing"
    | "routing"
    | "starting"
    | "running"
    | "waiting_for_tool"
    | "waiting_for_user"
    | "cancelling"
    | "recovering"
    | "completed"
    | "failed"
    | "cancelled";
  task: string;
  correlationId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancellationRequestedAt: string | null;
  cancellationReason: string | null;
  failureCode: string | null;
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

function database(): TestDatabase {
  if (!testDatabase) throw new Error("Test database has not been created");
  return testDatabase;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

function executionsUrl(organizationId: string, executionId?: string): string {
  const base = `/v1/organizations/${organizationId}/executions`;
  return executionId ? `${base}/${executionId}` : base;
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
    payload: { name: "Execution API Org" },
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

async function createAgent(token: string, organizationId: string): Promise<AgentResponse> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/agents`,
    headers: auth(token),
    payload: { name: "Execution API Agent", configuration: validAgentConfiguration() },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as AgentResponse;
}

async function createExecution(
  token: string,
  organizationId: string,
  agentId: string,
  overrides: Record<string, unknown> = {},
): Promise<ExecutionResponse> {
  const response = await server().inject({
    method: "POST",
    url: executionsUrl(organizationId),
    headers: auth(token),
    payload: { agentId, task: "Inspect repository", ...overrides },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ExecutionResponse;
}

async function leaseExecutionAsRunning(input: {
  organizationId: string;
  actorUserId: string;
  executionId: string;
}): Promise<void> {
  const db = database().database;
  const job = await getJobForExecution(db, input.organizationId, input.executionId);
  expect(job).toBeDefined();
  const { worker } = await createWorker(db, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId,
    name: `lease-${randomUUID().slice(0, 8)}`,
  });
  const connectionId = randomUUID();
  await db.db
    .update(workers)
    .set({ status: "online", connectionId })
    .where(eq(workers.id, worker.id));
  const claimed = await claimJob(db, {
    organizationId: input.organizationId,
    workerId: worker.id,
    connectionId,
    jobId: job?.id,
  });
  expect(claimed).toBeDefined();
  await transitionExecution(db, {
    organizationId: input.organizationId,
    executionId: input.executionId,
    actorUserId: input.actorUserId,
    to: "running",
  });
}

async function jobGenerationInterruptAt(executionId: string): Promise<Date | null> {
  const rows = await database()
    .database.db.select({ requestedAt: jobs.generationInterruptRequestedAt })
    .from(jobs)
    .where(eq(jobs.executionId, executionId));
  expect(rows).toHaveLength(1);
  return rows[0]?.requestedAt ?? null;
}

describe("execution API", () => {
  it("creates, lists, and reads executions without exposing agent configuration", async () => {
    const { token } = await setupUser("execution-api-owner");
    const organization = await createOrganization(token);
    const agent = await createAgent(token, organization.id);
    const correlationId = randomUUID();

    const execution = await createExecution(token, organization.id, agent.id, {
      task: "  Validate changes  ",
      correlationId,
    });
    expect(execution).toMatchObject({
      organizationId: organization.id,
      agentId: agent.id,
      status: "queued",
      task: "Validate changes",
      correlationId,
      startedAt: null,
      finishedAt: null,
      cancellationRequestedAt: null,
      failureCode: null,
    });
    expect(execution.requestedByUserId).toBeTypeOf("string");
    expect(execution).not.toHaveProperty("configuration");

    const list = await server().inject({
      method: "GET",
      url: executionsUrl(organization.id),
      headers: auth(token),
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { executions: ExecutionResponse[] }).executions).toEqual([execution]);

    const read = await server().inject({
      method: "GET",
      url: executionsUrl(organization.id, execution.id),
      headers: auth(token),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(execution);
  });

  it("accepts task-only execution requests and resolves the agent server-side", async () => {
    const { token } = await setupUser("execution-api-task-only");
    const organization = await createOrganization(token);
    const agent = await createAgent(token, organization.id);

    const response = await server().inject({
      method: "POST",
      url: executionsUrl(organization.id),
      headers: auth(token),
      payload: { task: "Review the task without choosing an agent" },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      agentId: agent.id,
      status: "queued",
      executionPlan: {
        mode: "automatic",
        primary: { provider: "openai", model: "gpt-5" },
      },
    });
  });

  it("validates requests and enforces organization membership", async () => {
    const owner = await setupUser("execution-api-validation-owner");
    const member = await setupUser("execution-api-validation-member");
    const outsider = await setupUser("execution-api-validation-outsider");
    const organization = await createOrganization(owner.token);
    await addMember(owner.token, organization.id, member.user.email, "member");
    const agent = await createAgent(owner.token, organization.id);

    const emptyTask = await server().inject({
      method: "POST",
      url: executionsUrl(organization.id),
      headers: auth(member.token),
      payload: { agentId: agent.id, task: "" },
    });
    expect(emptyTask.statusCode).toBe(400);

    const secretField = await server().inject({
      method: "POST",
      url: executionsUrl(organization.id),
      headers: auth(member.token),
      payload: { agentId: agent.id, task: "Valid task", apiKey: "secret" },
    });
    expect(secretField.statusCode).toBe(400);

    const unknownAgent = await server().inject({
      method: "POST",
      url: executionsUrl(organization.id),
      headers: auth(member.token),
      payload: { agentId: randomUUID(), task: "Valid task" },
    });
    expect(unknownAgent.statusCode).toBe(404);

    const outsiderCreate = await server().inject({
      method: "POST",
      url: executionsUrl(organization.id),
      headers: auth(outsider.token),
      payload: { agentId: agent.id, task: "Valid task" },
    });
    expect(outsiderCreate.statusCode).toBe(404);

    const unauthenticated = await server().inject({
      method: "GET",
      url: executionsUrl(organization.id),
    });
    expect(unauthenticated.statusCode).toBe(401);
  });

  it("cancels executions with requester and administrator boundaries", async () => {
    const owner = await setupUser("execution-api-cancel-owner");
    const requester = await setupUser("execution-api-cancel-requester");
    const other = await setupUser("execution-api-cancel-other");
    const admin = await setupUser("execution-api-cancel-admin");
    const organization = await createOrganization(owner.token);
    await addMember(owner.token, organization.id, requester.user.email, "member");
    await addMember(owner.token, organization.id, other.user.email, "member");
    await addMember(owner.token, organization.id, admin.user.email, "admin");
    const agent = await createAgent(owner.token, organization.id);

    const queued = await createExecution(requester.token, organization.id, agent.id);
    const denied = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, queued.id)}/cancel`,
      headers: auth(other.token),
      payload: {},
    });
    expect(denied.statusCode).toBe(403);

    const cancelled = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, queued.id)}/cancel`,
      headers: auth(requester.token),
      payload: { reason: "Not needed" },
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({
      status: "cancelled",
      cancellationReason: "Not needed",
    });
    expect((cancelled.json() as ExecutionResponse).cancellationRequestedAt).toBeTypeOf("string");

    const running = await createExecution(requester.token, organization.id, agent.id);
    await leaseExecutionAsRunning({
      organizationId: organization.id,
      actorUserId: requester.user.id,
      executionId: running.id,
    });
    const interrupted = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, running.id)}/interrupt`,
      headers: auth(requester.token),
      payload: { scope: "generation", reason: "Stop this response" },
    });
    expect(interrupted.statusCode).toBe(200);
    expect(interrupted.json()).toMatchObject({ status: "running" });

    const adminRequest = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, running.id)}/cancel`,
      headers: auth(admin.token),
      payload: {},
    });
    expect(adminRequest.statusCode).toBe(200);
    expect(adminRequest.json()).toMatchObject({ status: "cancelling" });
    expect((adminRequest.json() as ExecutionResponse).cancellationRequestedAt).toBeTypeOf("string");

    const afterCancelInterrupt = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, running.id)}/interrupt`,
      headers: auth(requester.token),
      payload: { scope: "generation", reason: "Interrupt during cancellation" },
    });
    expect(afterCancelInterrupt.statusCode).toBe(409);
    expect(afterCancelInterrupt.json()).toMatchObject({
      error: { code: "EXECUTION_CANCELLING" },
    });

    await transitionExecution(database().database, {
      organizationId: organization.id,
      executionId: running.id,
      actorUserId: admin.user.id,
      to: "cancelled",
    });
    const terminal = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, running.id)}/cancel`,
      headers: auth(admin.token),
      payload: {},
    });
    expect(terminal.statusCode).toBe(409);
  });

  it("enforces interrupt preconditions for leases, cancellation, and terminal state", async () => {
    const { user: owner, token } = await setupUser("execution-api-interrupt-owner");
    const organization = await createOrganization(token);
    const agent = await createAgent(token, organization.id);

    const queued = await createExecution(token, organization.id, agent.id);
    const unleased = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, queued.id)}/interrupt`,
      headers: auth(token),
      payload: { scope: "generation", reason: "Interrupt queued job" },
    });
    expect(unleased.statusCode).toBe(409);
    expect(unleased.json()).toMatchObject({
      error: { code: "EXECUTION_NOT_LEASED" },
    });
    expect(await jobGenerationInterruptAt(queued.id)).toBeNull();

    const leased = await createExecution(token, organization.id, agent.id);
    await leaseExecutionAsRunning({
      organizationId: organization.id,
      actorUserId: owner.id,
      executionId: leased.id,
    });
    const interruptUrl = `${executionsUrl(organization.id, leased.id)}/interrupt`;
    const first = await server().inject({
      method: "POST",
      url: interruptUrl,
      headers: auth(token),
      payload: { scope: "generation", reason: "  Pause generation  " },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ status: "running" });
    const firstRequestedAt = await jobGenerationInterruptAt(leased.id);
    expect(firstRequestedAt).not.toBeNull();

    const repeated = await server().inject({
      method: "POST",
      url: interruptUrl,
      headers: auth(token),
      payload: { scope: "generation", reason: "Pause again" },
    });
    expect(repeated.statusCode).toBe(200);
    expect(await jobGenerationInterruptAt(leased.id)).toEqual(firstRequestedAt);

    await transitionExecution(database().database, {
      organizationId: organization.id,
      executionId: leased.id,
      actorUserId: owner.id,
      to: "waiting_for_user",
    });
    const alreadyPaused = await server().inject({
      method: "POST",
      url: interruptUrl,
      headers: auth(token),
      payload: { scope: "generation", reason: "Already paused" },
    });
    expect(alreadyPaused.statusCode).toBe(200);
    expect(alreadyPaused.json()).toMatchObject({ status: "waiting_for_user" });

    const cancellable = await createExecution(token, organization.id, agent.id);
    await leaseExecutionAsRunning({
      organizationId: organization.id,
      actorUserId: owner.id,
      executionId: cancellable.id,
    });
    const cancelled = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, cancellable.id)}/cancel`,
      headers: auth(token),
      payload: {},
    });
    expect(cancelled.statusCode).toBe(200);
    const cancelledInterrupt = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, cancellable.id)}/interrupt`,
      headers: auth(token),
      payload: { scope: "generation", reason: "Too late" },
    });
    expect(cancelledInterrupt.statusCode).toBe(409);
    expect(cancelledInterrupt.json()).toMatchObject({
      error: { code: "EXECUTION_CANCELLING" },
    });

    await transitionExecution(database().database, {
      organizationId: organization.id,
      executionId: cancellable.id,
      actorUserId: owner.id,
      to: "cancelled",
    });
    const finishedInterrupt = await server().inject({
      method: "POST",
      url: `${executionsUrl(organization.id, cancellable.id)}/interrupt`,
      headers: auth(token),
      payload: { scope: "generation", reason: "After terminal" },
    });
    expect(finishedInterrupt.statusCode).toBe(409);
    expect(finishedInterrupt.json()).toMatchObject({
      error: { code: "EXECUTION_FINISHED" },
    });
  });
});
