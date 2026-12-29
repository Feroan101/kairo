import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { type RawData } from "ws";
import { createApp } from "../src/app.ts";
import { jobs } from "../src/db/schema.ts";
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
  status: string;
}

interface WorkerCredentialResponse {
  worker: { id: string };
  token: string;
}

interface JobResponse {
  id: string;
  status: string;
  attempt: number;
  leaseId: string | null;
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
    workerHeartbeatTimeoutSeconds: 30,
    workerStaleCheckIntervalMs: 60_000,
    jobLeaseDurationSeconds: 30,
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
    payload: { name: "Job WebSocket Org" },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as OrganizationResponse;
}

async function createAgent(token: string, organizationId: string): Promise<AgentResponse> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/agents`,
    headers: auth(token),
    payload: { name: "Job WebSocket Agent", configuration: validAgentConfiguration() },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as AgentResponse;
}

async function registerWorker(
  token: string,
  organizationId: string,
): Promise<WorkerCredentialResponse> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/workers`,
    headers: auth(token),
    payload: {
      name: `worker-${randomUUID().slice(0, 8)}`,
      capabilities: { runtime: "docker", maxConcurrentExecutions: 2 },
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as WorkerCredentialResponse;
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
    payload: { agentId, task: "Run on a worker" },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as ExecutionResponse;
}

async function readExecution(
  token: string,
  organizationId: string,
  executionId: string,
): Promise<ExecutionResponse> {
  const response = await server().inject({
    method: "GET",
    url: `/v1/organizations/${organizationId}/executions/${executionId}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json() as ExecutionResponse;
}

async function readJob(token: string, organizationId: string, jobId: string): Promise<JobResponse> {
  const response = await server().inject({
    method: "GET",
    url: `/v1/organizations/${organizationId}/jobs/${jobId}`,
    headers: auth(token),
  });
  expect(response.statusCode).toBe(200);
  return response.json() as JobResponse;
}

function connect(token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(socketUrl, { headers: { authorization: `Bearer ${token}` } });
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
    const onClose = (code: number, reason: Buffer) => {
      cleanup();
      reject(
        new Error(
          `Worker socket closed before a message arrived (code ${code}, reason ${reason.toString("utf8")})`,
        ),
      );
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

function sendJobMessage(socket: WebSocket, type: string, payload: Record<string, unknown>): void {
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

function executionEvent(executionId: string, jobId: string): Record<string, unknown> {
  return {
    eventId: randomUUID(),
    type: "execution.started",
    schemaVersion: "1.0.0",
    occurredAt: new Date().toISOString(),
    correlationId: executionId,
    source: { component: "kairo-harness", instanceId: executionId },
    payload: { jobId },
  };
}

describe("job WebSocket coordination", () => {
  it("dispatches, restores, renews, completes, and cancels jobs", async () => {
    const owner = await setupUser("job-ws-owner");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");

    const available = nextMessage(socket);
    const execution = await createExecution(owner.token, organization.id, agent.id);
    const availableMessage = await available;
    expect(availableMessage).toMatchObject({
      type: "worker.job.available",
      payload: { executionId: execution.id, organizationId: organization.id },
    });
    const jobId = availableMessage.payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a job id");

    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    let claimMessage = await claimed;
    while (claimMessage.type === "worker.job.available") {
      claimMessage = await nextMessage(socket);
    }
    expect(claimMessage).toMatchObject({
      type: "worker.job.claimed",
      payload: {
        jobId,
        executionId: execution.id,
        status: "claimed",
        attempt: 1,
        execution: {
          model: { provider: "openai", model: "gpt-5", streamResponses: true },
          grantedPermissions: ["filesystem.read"],
          policy: { maxIterations: 8, maxModelRequests: 8, maxToolCalls: 4 },
        },
        providerCredential: null,
      },
    });

    const updatedAgent = await server().inject({
      method: "PATCH",
      url: `/v1/organizations/${organization.id}/agents/${agent.id}`,
      headers: auth(owner.token),
      payload: {
        configuration: {
          ...validAgentConfiguration(),
          model: "gpt-5-mini",
          systemInstructions: "Changed after dispatch; execution must keep its snapshot.",
          modelSettings: {
            ...validAgentConfiguration().modelSettings,
            streamResponses: false,
          },
        },
      },
    });
    expect(updatedAgent.statusCode).toBe(200);
    const leaseId = claimMessage.payload.leaseId;
    if (typeof leaseId !== "string") throw new Error("Expected a job lease");

    const running = nextMessage(socket);
    sendJobMessage(socket, "worker.job.running", { jobId, leaseId });
    expect(await running).toMatchObject({
      type: "worker.job.updated",
      payload: { jobId, status: "running" },
    });

    const closed = nextClose(socket);
    socket.close(1000, "reconnect");
    await closed;

    const reconnected = await connect(worker.token);
    expect((await nextMessage(reconnected)).type).toBe("worker.registered");
    const restored = await nextMessage(reconnected);
    expect(restored).toMatchObject({
      type: "worker.job.assigned",
      payload: {
        jobId,
        executionId: execution.id,
        status: "running",
        leaseId,
        attempt: 1,
      },
    });

    const event = {
      eventId: randomUUID(),
      type: "execution.started",
      schemaVersion: "1.0.0",
      occurredAt: new Date().toISOString(),
      correlationId: execution.id,
      source: { component: "kairo-harness", instanceId: execution.id },
      payload: { taskId: jobId },
    };
    const firstAck = nextMessage(reconnected);
    sendJobMessage(reconnected, "worker.execution.event", { jobId, leaseId, event });
    expect(await firstAck).toMatchObject({
      type: "worker.execution.event.ack",
      payload: { jobId, leaseId, eventId: event.eventId },
    });

    const duplicateAck = nextMessage(reconnected);
    sendJobMessage(reconnected, "worker.execution.event", { jobId, leaseId, event });
    expect(await duplicateAck).toMatchObject({
      type: "worker.execution.event.ack",
      payload: { jobId, leaseId, eventId: event.eventId },
    });

    const renewed = nextMessage(reconnected);
    sendJobMessage(reconnected, "worker.job.renew", { jobId, leaseId });
    expect(await renewed).toMatchObject({
      type: "worker.job.renewed",
      payload: { jobId, leaseId },
    });

    const events = await server().inject({
      method: "GET",
      url: `/v1/organizations/${organization.id}/executions/${execution.id}/events`,
      headers: auth(owner.token),
    });
    expect(events.statusCode).toBe(200);
    expect(events.json()).toMatchObject({
      events: [
        {
          eventId: event.eventId,
          type: "execution.started",
          correlationId: execution.id,
          source: { component: "kairo-harness", instanceId: execution.id },
        },
      ],
    });

    const completed = nextMessage(reconnected);
    sendJobMessage(reconnected, "worker.job.completed", { jobId, leaseId });
    expect(await completed).toMatchObject({
      type: "worker.job.updated",
      payload: { jobId, status: "completed" },
    });
    expect((await readJob(owner.token, organization.id, jobId)).status).toBe("completed");
    expect((await readExecution(owner.token, organization.id, execution.id)).status).toBe(
      "completed",
    );

    const secondAvailable = nextMessage(reconnected);
    const secondExecution = await createExecution(owner.token, organization.id, agent.id);
    const secondAvailableMessage = await secondAvailable;
    expect(secondAvailableMessage).toMatchObject({
      type: "worker.job.available",
      payload: { executionId: secondExecution.id },
    });
    const secondJobId = secondAvailableMessage.payload.jobId;
    if (typeof secondJobId !== "string") throw new Error("Expected a second job id");

    const secondClaim = nextMessage(reconnected);
    sendJobMessage(reconnected, "worker.job.claim", { jobId: secondJobId });
    let secondClaimMessage = await secondClaim;
    while (secondClaimMessage.type === "worker.job.available") {
      secondClaimMessage = await nextMessage(reconnected);
    }
    const secondLeaseId = secondClaimMessage.payload.leaseId;
    if (typeof secondLeaseId !== "string") throw new Error("Expected a second lease");

    const cancellation = nextMessage(reconnected);
    const cancelResponse = await server().inject({
      method: "POST",
      url: `/v1/organizations/${organization.id}/executions/${secondExecution.id}/cancel`,
      headers: auth(owner.token),
      payload: { reason: "Stop this job" },
    });
    expect(cancelResponse.statusCode).toBe(200);
    expect(await cancellation).toMatchObject({
      type: "worker.job.cancel",
      payload: { jobId: secondJobId, leaseId: secondLeaseId, reason: "Stop this job" },
    });

    const cancelled = nextMessage(reconnected);
    sendJobMessage(reconnected, "worker.job.cancelled", {
      jobId: secondJobId,
      leaseId: secondLeaseId,
      reason: "Stopped by worker",
    });
    expect(await cancelled).toMatchObject({
      type: "worker.job.updated",
      payload: { jobId: secondJobId, status: "cancelled" },
    });
    expect((await readJob(owner.token, organization.id, secondJobId)).status).toBe("cancelled");
    expect((await readExecution(owner.token, organization.id, secondExecution.id)).status).toBe(
      "cancelled",
    );

    reconnected.close(1000, "done");
  });

  it("delivers durable generation interrupts and tracks interrupt state transitions", async () => {
    const owner = await setupUser("job-ws-generation-interrupt");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");

    const available = nextMessage(socket);
    const execution = await createExecution(owner.token, organization.id, agent.id);
    const availableMessage = await available;
    const jobId = availableMessage.payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a job id");

    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    let claimMessage = await claimed;
    while (claimMessage.type === "worker.job.available") {
      claimMessage = await nextMessage(socket);
    }
    const leaseId = claimMessage.payload.leaseId;
    if (typeof leaseId !== "string") throw new Error("Expected a job lease");

    const running = nextMessage(socket);
    sendJobMessage(socket, "worker.job.running", { jobId, leaseId });
    expect(await running).toMatchObject({
      type: "worker.job.updated",
      payload: { jobId, status: "running" },
    });

    const interrupt = nextMessage(socket);
    const interruptResponse = await server().inject({
      method: "POST",
      url: `/v1/organizations/${organization.id}/executions/${execution.id}/interrupt`,
      headers: auth(owner.token),
      payload: { scope: "generation", reason: "Stop this response" },
    });
    expect(interruptResponse.statusCode).toBe(200);
    const interruptMessage = await interrupt;
    expect(interruptMessage).toMatchObject({
      type: "worker.execution.generation_interrupt",
      payload: {
        jobId,
        leaseId,
        reason: "Stop this response",
      },
    });
    expect(interruptMessage.payload).toHaveProperty("requestedAt");
    expect(interruptMessage.payload).not.toHaveProperty("scope");

    const interruptEvent = {
      eventId: randomUUID(),
      type: "execution.generation.interrupted",
      schemaVersion: "1.0.0",
      occurredAt: new Date().toISOString(),
      correlationId: execution.id,
      source: { component: "kairo-harness", instanceId: execution.id },
      payload: { jobId, reason: "Stop this response" },
    };
    const interruptAck = nextMessage(socket);
    sendJobMessage(socket, "worker.execution.event", { jobId, leaseId, event: interruptEvent });
    expect(await interruptAck).toMatchObject({
      type: "worker.execution.event.ack",
      payload: { eventId: interruptEvent.eventId },
    });
    expect((await readExecution(owner.token, organization.id, execution.id)).status).toBe(
      "waiting_for_user",
    );

    const duplicateAck = nextMessage(socket);
    sendJobMessage(socket, "worker.execution.event", { jobId, leaseId, event: interruptEvent });
    expect(await duplicateAck).toMatchObject({
      type: "worker.execution.event.ack",
      payload: { eventId: interruptEvent.eventId },
    });
    expect((await readExecution(owner.token, organization.id, execution.id)).status).toBe(
      "waiting_for_user",
    );

    const resumeEvent = {
      ...interruptEvent,
      eventId: randomUUID(),
      type: "execution.generation.resumed",
      payload: { jobId },
    };
    const resumeAck = nextMessage(socket);
    sendJobMessage(socket, "worker.execution.event", { jobId, leaseId, event: resumeEvent });
    expect(await resumeAck).toMatchObject({
      type: "worker.execution.event.ack",
      payload: { eventId: resumeEvent.eventId },
    });
    expect((await readExecution(owner.token, organization.id, execution.id)).status).toBe(
      "running",
    );

    socket.close(1000, "done");
  });

  it("includes job and lease context when rejecting a job message", async () => {
    const owner = await setupUser("job-ws-error-context");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");

    const available = nextMessage(socket);
    await createExecution(owner.token, organization.id, agent.id);
    const jobId = (await available).payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a queued job id");

    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    const claim = await claimed;
    expect(claim.type).toBe("worker.job.claimed");
    const wrongLeaseId = randomUUID();

    const error = nextMessage(socket);
    sendJobMessage(socket, "worker.job.running", { jobId, leaseId: wrongLeaseId });
    expect(await error).toMatchObject({
      type: "worker.error",
      payload: {
        code: "LEASE_OWNERSHIP_MISMATCH",
        jobId,
        leaseId: wrongLeaseId,
      },
    });

    socket.close(1000, "done");
  });

  it("rejects execution events for an expired lease", async () => {
    const owner = await setupUser("job-ws-expired-event");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");

    const available = nextMessage(socket);
    const execution = await createExecution(owner.token, organization.id, agent.id);
    const availableMessage = await available;
    const jobId = availableMessage.payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a job id");

    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    let claim = await claimed;
    while (claim.type === "worker.job.available") {
      claim = await nextMessage(socket);
    }
    const leaseId = claim.payload.leaseId;
    if (typeof leaseId !== "string") throw new Error("Expected a job lease");

    const expiredAt = new Date(Date.now() - 60_000);
    await testDatabase?.database.db
      .update(jobs)
      .set({ claimedAt: new Date(expiredAt.getTime() - 60_000), leaseExpiresAt: expiredAt })
      .where(eq(jobs.id, jobId));

    const error = nextMessage(socket);
    sendJobMessage(socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: executionEvent(execution.id, jobId),
    });
    expect(await error).toMatchObject({
      type: "worker.error",
      payload: { code: "LEASE_EXPIRED", jobId, leaseId },
    });

    const events = await server().inject({
      method: "GET",
      url: `/v1/organizations/${organization.id}/executions/${execution.id}/events`,
      headers: auth(owner.token),
    });
    expect(events.json()).toMatchObject({ events: [] });
    socket.close(1000, "done");
  });

  it("rejects execution events for an inactive job", async () => {
    const owner = await setupUser("job-ws-inactive-event");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");

    const available = nextMessage(socket);
    const execution = await createExecution(owner.token, organization.id, agent.id);
    const availableMessage = await available;
    const jobId = availableMessage.payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a job id");

    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    let claim = await claimed;
    while (claim.type === "worker.job.available") {
      claim = await nextMessage(socket);
    }
    const leaseId = claim.payload.leaseId;
    if (typeof leaseId !== "string") throw new Error("Expected a job lease");

    await testDatabase?.database.db
      .update(jobs)
      .set({ status: "completed", finishedAt: new Date() })
      .where(eq(jobs.id, jobId));

    const error = nextMessage(socket);
    sendJobMessage(socket, "worker.execution.event", {
      jobId,
      leaseId,
      event: executionEvent(execution.id, jobId),
    });
    expect(await error).toMatchObject({
      type: "worker.error",
      payload: { code: "JOB_NOT_ACTIVE", jobId, leaseId },
    });

    const events = await server().inject({
      method: "GET",
      url: `/v1/organizations/${organization.id}/executions/${execution.id}/events`,
      headers: auth(owner.token),
    });
    expect(events.json()).toMatchObject({ events: [] });
    socket.close(1000, "done");
  });

  it("sends a null lease when a retryable failure requeues a job", async () => {
    const owner = await setupUser("job-ws-retry-update");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");

    const available = nextMessage(socket);
    await createExecution(owner.token, organization.id, agent.id);
    const jobId = (await available).payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a queued job id");

    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    const leaseId = (await claimed).payload.leaseId;
    if (typeof leaseId !== "string") throw new Error("Expected a job lease");

    const updated = nextMessage(socket);
    sendJobMessage(socket, "worker.job.failed", {
      jobId,
      leaseId,
      failureCode: "RUNTIME_UNAVAILABLE",
      reason: "Runtime restart",
      retryable: true,
    });
    expect(await updated).toMatchObject({
      type: "worker.job.updated",
      payload: {
        jobId,
        status: "queued",
        leaseId: null,
        attempt: 1,
      },
    });

    socket.close(1000, "done");
  });

  it("notifies a newly connected worker about already queued jobs", async () => {
    const owner = await setupUser("job-ws-queued");
    const organization = await createOrganization(owner.token);
    const agent = await createAgent(owner.token, organization.id);
    const worker = await registerWorker(owner.token, organization.id);
    const execution = await createExecution(owner.token, organization.id, agent.id);

    const socket = await connect(worker.token);
    expect((await nextMessage(socket)).type).toBe("worker.registered");
    const available = await nextMessage(socket);
    expect(available).toMatchObject({
      type: "worker.job.available",
      payload: { executionId: execution.id, organizationId: organization.id },
    });

    const jobId = available.payload.jobId;
    if (typeof jobId !== "string") throw new Error("Expected a queued job id");
    const claimed = nextMessage(socket);
    sendJobMessage(socket, "worker.job.claim", { jobId });
    expect(await claimed).toMatchObject({
      type: "worker.job.claimed",
      payload: { jobId, executionId: execution.id },
    });

    socket.close(1000, "done");
  });
});
