import { randomUUID } from "node:crypto";
import type { WorkerCapabilities } from "@kairo/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/service.ts";
import { agents, auditEvents, executions, jobs } from "../src/db/schema.ts";
import {
  createExecution,
  requestExecutionCancellation,
  transitionExecution,
} from "../src/executions/service.ts";
import { createOrganization, registerUser } from "../src/identity/service.ts";
import type { JobRequirements } from "../src/jobs/requirements.ts";
import {
  claimJob,
  expireJobLeases,
  getJobForExecution,
  listJobs,
  renewJobLease,
  reportJobStatus,
  requestJobCancellation,
} from "../src/jobs/service.ts";
import { hashWorkerToken } from "../src/workers/credentials.ts";
import { createWorker, markWorkerConnected, type WorkerSummary } from "../src/workers/service.ts";
import { validAgentConfiguration } from "./helpers/agent-configuration.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/database.ts";

let testDatabase: TestDatabase | undefined;

beforeAll(async () => {
  testDatabase = await createTestDatabase();
});

afterAll(async () => {
  await testDatabase?.dispose();
});

function database(): TestDatabase {
  if (!testDatabase) throw new Error("Test database has not been created");
  return testDatabase;
}

async function setupOrganization(prefix: string) {
  const db = database().database;
  const suffix = randomUUID().slice(0, 8);
  const owner = await registerUser(db, {
    email: `${prefix}-${suffix}@example.com`,
    password: "password1234",
  });
  const organization = await createOrganization(db, owner.id, `${prefix} ${suffix}`);
  const agent = await createAgent(db, {
    organizationId: organization.id,
    createdByUserId: owner.id,
    name: `${prefix} Agent`,
    configuration: validAgentConfiguration(),
  });
  return { owner, organization, agent };
}

async function onlineWorker(input: {
  organizationId: string;
  userId: string;
  name: string;
  capabilities?: WorkerCapabilities;
}): Promise<{ worker: WorkerSummary; connectionId: string; tokenHash: string }> {
  const db = database().database;
  const created = await createWorker(db, {
    organizationId: input.organizationId,
    actorUserId: input.userId,
    name: input.name,
    capabilities: input.capabilities,
  });
  const connectionId = randomUUID();
  const tokenHash = hashWorkerToken(created.token);
  const connected = await markWorkerConnected(db, {
    workerId: created.worker.id,
    connectionId,
    tokenHash,
  });
  if (!connected) {
    throw new Error("Failed to connect test worker");
  }
  return { worker: created.worker, connectionId, tokenHash };
}

async function createQueuedJob(input: {
  organizationId: string;
  userId: string;
  agentId: string;
  task: string;
  requiredCapabilities?: JobRequirements;
}) {
  const db = database().database;
  const execution = await createExecution(db, {
    organizationId: input.organizationId,
    requestedByUserId: input.userId,
    agentId: input.agentId,
    task: input.task,
    requiredCapabilities: input.requiredCapabilities,
  });
  const job = await getJobForExecution(db, input.organizationId, execution.id);
  if (!job) throw new Error("Failed to read queued job");
  return { execution, job };
}

async function auditActionsForJob(jobId: string): Promise<string[]> {
  const rows = await database()
    .database.db.select({ action: auditEvents.action })
    .from(auditEvents)
    .where(and(eq(auditEvents.targetType, "job"), eq(auditEvents.targetId, jobId)));
  return rows.map((row) => row.action);
}

describe("job coordination", () => {
  it("creates one queued job per execution with durable separation", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-create");
    const { execution, job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Coordinate this task",
      requiredCapabilities: { runtime: "docker", labels: { pool: "gpu" } },
    });

    expect(job).toMatchObject({
      organizationId: organization.id,
      executionId: execution.id,
      agentId: agent.id,
      status: "queued",
      requiredCapabilities: { runtime: "docker", labels: { pool: "gpu" } },
      workerId: null,
      leaseId: null,
      attempt: 0,
      maxAttempts: 3,
      leaseExpiresAt: null,
    });
    expect((await listJobs(db, organization.id)).map((row) => row.id)).toContain(job.id);
    expect(await getJobForExecution(db, randomUUID(), execution.id)).toBeUndefined();
    expect(await auditActionsForJob(job.id)).toContain("job.queued");

    await expect(
      db.db.insert(jobs).values({
        organizationId: organization.id,
        executionId: execution.id,
        agentId: agent.id,
        status: "queued",
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
  });

  it("lets exactly one of two concurrent workers claim a job", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-concurrent");
    const { job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "One winner",
      requiredCapabilities: { runtime: "docker" },
    });
    const first = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "concurrent-a",
      capabilities: { runtime: "docker" },
    });
    const second = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "concurrent-b",
      capabilities: { runtime: "docker" },
    });

    const results = await Promise.all([
      claimJob(db, {
        organizationId: organization.id,
        workerId: first.worker.id,
        connectionId: first.connectionId,
        jobId: job.id,
      }),
      claimJob(db, {
        organizationId: organization.id,
        workerId: second.worker.id,
        connectionId: second.connectionId,
        jobId: job.id,
      }),
    ]);
    const claimed = results.filter((result) => result !== undefined);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.job).toMatchObject({
      id: job.id,
      status: "claimed",
      attempt: 1,
    });
    expect(claimed[0]?.job.workerId).toMatch(/^[0-9a-f-]{36}$/);
    expect(claimed[0]?.job.leaseId).not.toBeNull();

    const [stored] = await db.db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(stored?.status).toBe("claimed");
    expect(stored?.workerId).toBe(claimed[0]?.job.workerId);
  });

  it("does not claim queued jobs for terminal executions", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-terminal-execution");
    const { job, execution } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Do not dispatch",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "terminal-worker",
      capabilities: { runtime: "docker" },
    });

    await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: owner.id,
      to: "cancelled",
    });
    expect(await getJobForExecution(db, organization.id, execution.id)).toMatchObject({
      status: "queued",
    });
    expect(
      await claimJob(db, {
        organizationId: organization.id,
        workerId: worker.worker.id,
        connectionId: worker.connectionId,
        jobId: job.id,
      }),
    ).toBeUndefined();
  });

  it("enforces organization scope, capabilities, and worker capacity", async () => {
    const db = database().database;
    const allowed = await setupOrganization("job-eligibility");
    const foreign = await setupOrganization("job-eligibility-foreign");
    const { job } = await createQueuedJob({
      organizationId: allowed.organization.id,
      userId: allowed.owner.id,
      agentId: allowed.agent.id,
      task: "Capability gated",
      requiredCapabilities: { runtime: "docker", labels: { pool: "gpu" } },
    });

    const foreignWorker = await onlineWorker({
      organizationId: foreign.organization.id,
      userId: foreign.owner.id,
      name: "foreign-worker",
      capabilities: { runtime: "docker", labels: { pool: "gpu" } },
    });
    expect(
      await claimJob(db, {
        organizationId: foreign.organization.id,
        workerId: foreignWorker.worker.id,
        connectionId: foreignWorker.connectionId,
      }),
    ).toBeUndefined();

    const wrongRuntime = await onlineWorker({
      organizationId: allowed.organization.id,
      userId: allowed.owner.id,
      name: "wrong-runtime",
      capabilities: { runtime: "podman", labels: { pool: "gpu" } },
    });
    expect(
      await claimJob(db, {
        organizationId: allowed.organization.id,
        workerId: wrongRuntime.worker.id,
        connectionId: wrongRuntime.connectionId,
      }),
    ).toBeUndefined();

    const wrongLabel = await onlineWorker({
      organizationId: allowed.organization.id,
      userId: allowed.owner.id,
      name: "wrong-label",
      capabilities: { runtime: "docker", labels: { pool: "cpu" } },
    });
    expect(
      await claimJob(db, {
        organizationId: allowed.organization.id,
        workerId: wrongLabel.worker.id,
        connectionId: wrongLabel.connectionId,
      }),
    ).toBeUndefined();

    const capable = await onlineWorker({
      organizationId: allowed.organization.id,
      userId: allowed.owner.id,
      name: "capable",
      capabilities: {
        runtime: "docker",
        labels: { pool: "gpu" },
        maxConcurrentExecutions: 1,
      },
    });
    const firstClaim = await claimJob(db, {
      organizationId: allowed.organization.id,
      workerId: capable.worker.id,
      connectionId: capable.connectionId,
    });
    expect(firstClaim?.job.id).toBe(job.id);

    await createQueuedJob({
      organizationId: allowed.organization.id,
      userId: allowed.owner.id,
      agentId: allowed.agent.id,
      task: "Second job exceeds capacity",
      requiredCapabilities: { runtime: "docker", labels: { pool: "gpu" } },
    });
    expect(
      await claimJob(db, {
        organizationId: allowed.organization.id,
        workerId: capable.worker.id,
        connectionId: capable.connectionId,
      }),
    ).toBeUndefined();
  });

  it("claims jobs with the harness spec snapshotted at execution creation", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-snapshot");
    const { job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Snapshot me",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "snapshot-worker",
      capabilities: { runtime: "docker" },
    });

    await db.db
      .update(agents)
      .set({
        configuration: {
          ...validAgentConfiguration(),
          model: "gpt-5-mini",
          systemInstructions: "Changed after execution creation",
          modelSettings: {
            ...validAgentConfiguration().modelSettings,
            streamResponses: false,
          },
        },
      })
      .where(eq(agents.id, agent.id));

    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
    });

    expect(claim?.harnessSpec).toMatchObject({
      model: { provider: "openai", model: "gpt-5", streamResponses: true },
      systemInstructions: "You are a helpful coding agent.",
    });
  });

  it("renews leases only for the current owner and connection", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-lease");
    const { job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Lease me",
    });
    const first = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "lease-owner",
      capabilities: { runtime: "docker" },
    });
    const other = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "lease-other",
      capabilities: { runtime: "docker" },
    });
    const now = new Date();
    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: first.worker.id,
      connectionId: first.connectionId,
      jobId: job.id,
      leaseDurationSeconds: 30,
      now,
    });
    if (!claim?.job.leaseId) throw new Error("Expected a leased job");

    await expect(
      renewJobLease(db, {
        organizationId: organization.id,
        workerId: first.worker.id,
        connectionId: first.connectionId,
        jobId: job.id,
        leaseId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "LEASE_OWNERSHIP_MISMATCH" });

    await expect(
      renewJobLease(db, {
        organizationId: organization.id,
        workerId: other.worker.id,
        connectionId: other.connectionId,
        jobId: job.id,
        leaseId: claim.job.leaseId,
      }),
    ).rejects.toMatchObject({ code: "LEASE_OWNERSHIP_MISMATCH" });

    const replacementConnection = randomUUID();
    await markWorkerConnected(db, {
      workerId: first.worker.id,
      connectionId: replacementConnection,
      tokenHash: first.tokenHash,
    });

    await expect(
      renewJobLease(db, {
        organizationId: organization.id,
        workerId: first.worker.id,
        connectionId: first.connectionId,
        jobId: job.id,
        leaseId: claim.job.leaseId,
      }),
    ).rejects.toMatchObject({ code: "WORKER_CONNECTION_STALE" });

    const renewed = await renewJobLease(db, {
      organizationId: organization.id,
      workerId: first.worker.id,
      connectionId: replacementConnection,
      jobId: job.id,
      leaseId: claim.job.leaseId,
      leaseDurationSeconds: 45,
      now,
    });

    expect(renewed.leaseExpiresAt?.getTime()).toBe(now.getTime() + 45_000);
    expect(renewed.lastLeaseRenewedAt?.toISOString()).toBe(now.toISOString());
    expect(renewed.workerId).toBe(first.worker.id);
    expect(renewed.leaseId).toBe(claim.job.leaseId);

    const stored = await db.db.select().from(jobs).where(eq(jobs.id, job.id)).limit(1);
    expect(stored[0]?.workerId).toBe(first.worker.id);
    expect(stored[0]?.leaseId).toBe(claim.job.leaseId);
    expect(stored[0]?.leaseExpiresAt?.toISOString()).toBe(
      new Date(now.getTime() + 45_000).toISOString(),
    );
  });

  it("rejects renewal after a lease expires", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-expired-lease");
    const { job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Expire my lease",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "expired-lease-worker",
      capabilities: { runtime: "docker" },
    });
    const now = new Date();
    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
      leaseDurationSeconds: 1,
      now,
    });
    if (!claim?.job.leaseId) throw new Error("Expected a leased job");

    await expect(
      renewJobLease(db, {
        organizationId: organization.id,
        workerId: worker.worker.id,
        connectionId: worker.connectionId,
        jobId: job.id,
        leaseId: claim.job.leaseId,
        now: new Date(now.getTime() + 2_000),
      }),
    ).rejects.toMatchObject({ code: "LEASE_EXPIRED" });
  });

  it("expires abandoned leases, retries within limits, and never duplicates active assignments", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-recovery");
    const { job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Recover me",
    });
    const first = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "recovery-a",
      capabilities: { runtime: "docker" },
    });
    const second = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "recovery-b",
      capabilities: { runtime: "docker" },
    });
    const now = new Date();
    const firstClaim = await claimJob(db, {
      organizationId: organization.id,
      workerId: first.worker.id,
      connectionId: first.connectionId,
      jobId: job.id,
      leaseDurationSeconds: 5,
      now,
    });
    if (!firstClaim?.job.leaseId) throw new Error("Expected first claim");

    const firstExpiry = (
      await expireJobLeases(db, { now: new Date(now.getTime() + 6_000) })
    ).filter((result) => result.job.id === job.id);
    expect(firstExpiry).toHaveLength(1);
    expect(firstExpiry[0]).toMatchObject({ outcome: "requeued" });
    expect(firstExpiry[0]?.job).toMatchObject({
      id: job.id,
      status: "queued",
      workerId: null,
      leaseId: null,
      attempt: 1,
    });

    const secondClaim = await claimJob(db, {
      organizationId: organization.id,
      workerId: second.worker.id,
      connectionId: second.connectionId,
      jobId: job.id,
      leaseDurationSeconds: 5,
      now: new Date(now.getTime() + 7_000),
    });
    expect(secondClaim?.job).toMatchObject({ id: job.id, status: "claimed", attempt: 2 });
    expect(secondClaim?.job.leaseId).not.toBe(firstClaim.job.leaseId);

    await expect(
      reportJobStatus(db, {
        organizationId: organization.id,
        workerId: first.worker.id,
        connectionId: first.connectionId,
        jobId: job.id,
        leaseId: firstClaim.job.leaseId,
        to: "running",
      }),
    ).rejects.toMatchObject({ code: "LEASE_OWNERSHIP_MISMATCH" });

    const secondExpiry = (
      await expireJobLeases(db, { now: new Date(now.getTime() + 13_000) })
    ).filter((result) => result.job.id === job.id);
    expect(secondExpiry[0]?.outcome).toBe("requeued");

    const thirdClaim = await claimJob(db, {
      organizationId: organization.id,
      workerId: first.worker.id,
      connectionId: first.connectionId,
      jobId: job.id,
      leaseDurationSeconds: 5,
      now: new Date(now.getTime() + 14_000),
    });
    expect(thirdClaim?.job.attempt).toBe(3);

    const finalExpiry = (
      await expireJobLeases(db, { now: new Date(now.getTime() + 20_000) })
    ).filter((result) => result.job.id === job.id);
    expect(finalExpiry[0]).toMatchObject({ outcome: "failed" });
    expect(finalExpiry[0]?.job).toMatchObject({
      status: "failed",
      failureCode: "LEASE_EXPIRED",
    });

    const active = await db.db
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, job.id), eq(jobs.status, "claimed")));
    expect(active).toHaveLength(0);
    expect(await auditActionsForJob(job.id)).toEqual(
      expect.arrayContaining([
        "job.claimed",
        "job.lease_expired",
        "job.retry_scheduled",
        "job.retry_exhausted",
        "job.failed",
      ]),
    );
  });

  it("validates job transitions and treats repeated terminal reports as idempotent", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-transitions");
    const { job } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Advance me",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "transition-worker",
      capabilities: { runtime: "docker" },
    });
    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
    });
    if (!claim?.job.leaseId) throw new Error("Expected a leased job");
    const lease = {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
      leaseId: claim.job.leaseId,
    };

    expect((await reportJobStatus(db, { ...lease, to: "accepted" })).job.status).toBe("accepted");
    expect((await reportJobStatus(db, { ...lease, to: "accepted" })).changed).toBe(false);
    expect((await reportJobStatus(db, { ...lease, to: "running" })).job.status).toBe("running");
    const completed = await reportJobStatus(db, { ...lease, to: "completed" });
    expect(completed.job).toMatchObject({ status: "completed", leaseExpiresAt: null });
    expect(completed.job.finishedAt).not.toBeNull();
    expect((await reportJobStatus(db, { ...lease, to: "completed" })).changed).toBe(false);

    await expect(reportJobStatus(db, { ...lease, to: "running" })).rejects.toMatchObject({
      code: "INVALID_TRANSITION",
    });

    expect(await auditActionsForJob(job.id)).toEqual(
      expect.arrayContaining(["job.claimed", "job.accepted", "job.started", "job.completed"]),
    );
  });

  it("requires a failure code and records failed execution state", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-failure");
    const { job, execution } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Fail me",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "failure-worker",
      capabilities: { runtime: "docker" },
    });
    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
    });
    if (!claim?.job.leaseId) throw new Error("Expected a leased job");
    const lease = {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
      leaseId: claim.job.leaseId,
    };

    await expect(
      reportJobStatus(db, { ...lease, to: "failed", failureCode: "bad code" }),
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION_ERROR" });

    const failed = await reportJobStatus(db, {
      ...lease,
      to: "failed",
      failureCode: "WORKER_ERROR",
    });
    expect(failed.job).toMatchObject({ status: "failed", failureCode: "WORKER_ERROR" });

    const [executionStatus] = await db.db
      .select()
      .from(executions)
      .where(eq(executions.id, execution.id));
    expect(executionStatus).toMatchObject({
      status: "failed",
      failureCode: "WORKER_ERROR",
    });
  });

  it("retries retryable worker failures and exhausts the attempt limit", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-retry");
    const { job, execution } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Retry me",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "retry-worker",
      capabilities: { runtime: "docker" },
    });

    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
    });
    if (!claim?.job.leaseId) throw new Error("Expected a leased job");
    let leaseId: string = claim.job.leaseId;
    await reportJobStatus(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
      leaseId,
      to: "running",
    });

    const firstFailure = await reportJobStatus(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
      leaseId,
      to: "failed",
      failureCode: "TRANSIENT_ERROR",
      retryable: true,
    });
    expect(firstFailure).toMatchObject({
      changed: true,
      retried: true,
      job: { status: "queued", workerId: null, leaseId: null, attempt: 1 },
    });
    expect(await getJobForExecution(db, organization.id, execution.id)).toMatchObject({
      status: "queued",
      workerId: null,
    });
    const [recovering] = await db.db
      .select()
      .from(executions)
      .where(eq(executions.id, execution.id));
    expect(recovering?.status).toBe("recovering");

    for (let attempt = 2; attempt <= 3; attempt += 1) {
      const retryClaim = await claimJob(db, {
        organizationId: organization.id,
        workerId: worker.worker.id,
        connectionId: worker.connectionId,
        jobId: job.id,
      });
      expect(retryClaim?.job.attempt).toBe(attempt);
      if (!retryClaim?.job.leaseId) throw new Error("Expected a retry lease");
      leaseId = retryClaim.job.leaseId;
      await reportJobStatus(db, {
        organizationId: organization.id,
        workerId: worker.worker.id,
        connectionId: worker.connectionId,
        jobId: job.id,
        leaseId,
        to: "running",
      });
      const failure = await reportJobStatus(db, {
        organizationId: organization.id,
        workerId: worker.worker.id,
        connectionId: worker.connectionId,
        jobId: job.id,
        leaseId,
        to: "failed",
        failureCode: "TRANSIENT_ERROR",
        retryable: true,
      });
      if (attempt < 3) {
        expect(failure).toMatchObject({ retried: true, job: { status: "queued" } });
      } else {
        expect(failure).toMatchObject({
          retried: false,
          retryExhausted: true,
          job: { status: "failed", failureCode: "TRANSIENT_ERROR" },
        });
      }
    }

    expect(await auditActionsForJob(job.id)).toEqual(
      expect.arrayContaining([
        "job.failure_reported",
        "job.retry_scheduled",
        "job.retry_exhausted",
        "job.failed",
      ]),
    );
  });

  it("cancels queued and active jobs and audits the transitions", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-cancel");
    const queued = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Cancel queued",
    });
    const queuedCancellation = await requestJobCancellation(db, {
      organizationId: organization.id,
      executionId: queued.execution.id,
      actorUserId: owner.id,
      reason: "Not needed",
    });
    expect(queuedCancellation).toMatchObject({
      job: { status: "cancelled", cancellationReason: "Not needed" },
      changed: true,
      notifyWorker: false,
    });
    expect(await auditActionsForJob(queued.job.id)).toEqual(
      expect.arrayContaining(["job.cancellation_requested", "job.cancelled"]),
    );

    const active = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Cancel active",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "cancel-worker",
      capabilities: { runtime: "docker" },
    });
    const claim = await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: active.job.id,
    });
    if (!claim?.job.leaseId) throw new Error("Expected a leased job");

    const requested = await requestJobCancellation(db, {
      organizationId: organization.id,
      executionId: active.execution.id,
      actorUserId: owner.id,
      reason: "Stop now",
    });
    expect(requested).toMatchObject({
      job: { status: "claimed", cancellationReason: "Stop now" },
      changed: true,
      notifyWorker: true,
    });

    const cancelled = await reportJobStatus(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: active.job.id,
      leaseId: claim.job.leaseId,
      to: "cancelled",
      reason: "Stopped",
    });
    expect(cancelled.job).toMatchObject({
      status: "cancelled",
      cancellationReason: "Stopped",
    });

    const viaExecution = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Cancel via execution",
    });
    const executionCancellation = await requestExecutionCancellation(db, {
      organizationId: organization.id,
      executionId: viaExecution.execution.id,
      actorUserId: owner.id,
      reason: "Execution cancellation",
    });
    expect(executionCancellation?.status).toBe("cancelled");
    expect(await getJobForExecution(db, organization.id, viaExecution.execution.id)).toMatchObject({
      status: "cancelled",
      cancellationReason: "Execution cancellation",
    });
  });

  it("cancels an active job when its abandoned lease expires", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization("job-cancel-expired");
    const { job, execution } = await createQueuedJob({
      organizationId: organization.id,
      userId: owner.id,
      agentId: agent.id,
      task: "Cancel on expiry",
    });
    const worker = await onlineWorker({
      organizationId: organization.id,
      userId: owner.id,
      name: "cancel-expired-worker",
      capabilities: { runtime: "docker" },
    });
    const now = new Date();
    await claimJob(db, {
      organizationId: organization.id,
      workerId: worker.worker.id,
      connectionId: worker.connectionId,
      jobId: job.id,
      leaseDurationSeconds: 5,
      now,
    });
    await requestJobCancellation(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: owner.id,
      reason: "Cancel while leased",
      now,
    });

    const [expired] = (await expireJobLeases(db, { now: new Date(now.getTime() + 6_000) })).filter(
      (result) => result.job.id === job.id,
    );
    expect(expired).toMatchObject({
      outcome: "cancelled",
      job: { status: "cancelled", cancellationReason: "Cancel while leased" },
    });
  });
});
