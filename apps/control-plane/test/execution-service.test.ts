import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/service.ts";
import { agents, auditEvents, executions } from "../src/db/schema.ts";
import {
  assertExecutionCancellationAccess,
  getExecutionAccess,
} from "../src/executions/authorization.ts";
import {
  createExecution,
  getExecution,
  listExecutions,
  requestExecutionCancellation,
  transitionExecution,
} from "../src/executions/service.ts";
import {
  addOrganizationMember,
  createOrganization,
  registerUser,
} from "../src/identity/service.ts";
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

async function setupOrganization() {
  const db = database().database;
  const suffix = randomUUID().slice(0, 8);
  const owner = await registerUser(db, {
    email: `execution-owner-${suffix}@example.com`,
    password: "password1234",
  });
  const member = await registerUser(db, {
    email: `execution-member-${suffix}@example.com`,
    password: "password1234",
  });
  const otherMember = await registerUser(db, {
    email: `execution-other-${suffix}@example.com`,
    password: "password1234",
  });
  const admin = await registerUser(db, {
    email: `execution-admin-${suffix}@example.com`,
    password: "password1234",
  });
  const outsider = await registerUser(db, {
    email: `execution-outsider-${suffix}@example.com`,
    password: "password1234",
  });
  const organization = await createOrganization(db, owner.id, "Execution Org");
  await addOrganizationMember(db, organization.id, member.email, "member");
  await addOrganizationMember(db, organization.id, otherMember.email, "member");
  await addOrganizationMember(db, organization.id, admin.email, "admin");
  const agent = await createAgent(db, {
    organizationId: organization.id,
    createdByUserId: owner.id,
    name: "Execution Agent",
    configuration: validAgentConfiguration(),
  });
  return { owner, member, otherMember, admin, outsider, organization, agent };
}

async function auditActionsFor(executionId: string): Promise<string[]> {
  const rows = await database()
    .database.db.select({ action: auditEvents.action })
    .from(auditEvents)
    .where(and(eq(auditEvents.targetType, "execution"), eq(auditEvents.targetId, executionId)));
  return rows.map((row) => row.action);
}

describe("execution service", () => {
  it("creates queued executions with traceable metadata", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();
    const correlationId = randomUUID();

    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "  Review the pull request  ",
      correlationId,
    });
    const second = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Run tests",
    });

    expect(execution).toMatchObject({
      organizationId: organization.id,
      agentId: agent.id,
      requestedByUserId: member.id,
      status: "queued",
      task: "Review the pull request",
      correlationId,
      startedAt: null,
      finishedAt: null,
      cancellationRequestedAt: null,
      failureCode: null,
    });
    expect(execution.createdAt).toBeInstanceOf(Date);
    expect(await auditActionsFor(execution.id)).toContain("execution.created");
    expect((await getExecution(db, organization.id, execution.id))?.id).toBe(execution.id);
    expect((await listExecutions(db, organization.id)).map((row) => row.id)).toEqual([
      execution.id,
      second.id,
    ]);
    expect(await getExecution(db, randomUUID(), execution.id)).toBeUndefined();
  });

  it("enforces lifecycle transitions and records audit events", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();
    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Complete lifecycle",
    });

    const starting = await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      to: "starting",
    });
    expect(starting?.status).toBe("starting");
    expect(starting?.startedAt).not.toBeNull();

    const running = await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      to: "running",
    });
    expect(running?.status).toBe("running");

    const completed = await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      to: "completed",
    });
    expect(completed?.status).toBe("completed");
    expect(completed?.finishedAt).not.toBeNull();

    await expect(
      transitionExecution(db, {
        organizationId: organization.id,
        executionId: execution.id,
        actorUserId: member.id,
        to: "running",
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "INVALID_TRANSITION" });
    expect(await auditActionsFor(execution.id)).toEqual(
      expect.arrayContaining([
        "execution.created",
        "execution.starting",
        "execution.started",
        "execution.completed",
      ]),
    );
  });

  it("records failure codes and rejects malformed failure data", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();
    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Fail lifecycle",
    });

    const failed = await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      to: "failed",
      failureCode: "WORKER_ERROR",
    });
    expect(failed?.status).toBe("failed");
    expect(failed?.failureCode).toBe("WORKER_ERROR");
    expect(failed?.finishedAt).not.toBeNull();

    const another = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Reject bad failure code",
    });
    await expect(
      transitionExecution(db, {
        organizationId: organization.id,
        executionId: another.id,
        actorUserId: member.id,
        to: "failed",
        failureCode: "bad code",
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION_ERROR" });
  });

  it("records cancellation requests without terminating running executions", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();
    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Cancellable work",
    });
    await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      to: "running",
    });

    const requested = await requestExecutionCancellation(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      reason: "No longer needed",
    });
    expect(requested?.status).toBe("running");
    expect(requested?.cancellationRequestedAt).not.toBeNull();
    expect(requested?.cancellationReason).toBe("No longer needed");
    expect(requested?.finishedAt).toBeNull();

    const repeated = await requestExecutionCancellation(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      reason: "Different reason",
    });
    expect(repeated?.cancellationRequestedAt?.getTime()).toBe(
      requested?.cancellationRequestedAt?.getTime(),
    );
    expect(repeated?.cancellationReason).toBe("No longer needed");
    expect(
      (await auditActionsFor(execution.id)).filter(
        (action) => action === "execution.cancellation_requested",
      ),
    ).toHaveLength(1);

    const cancelled = await transitionExecution(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      to: "cancelled",
    });
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.finishedAt).not.toBeNull();
  });

  it("cancels queued executions immediately and rejects repeated terminal cancellation", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();
    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Queued work",
    });

    const cancelled = await requestExecutionCancellation(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: member.id,
      reason: "Cancelled before start",
    });
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.cancellationRequestedAt).not.toBeNull();
    expect(cancelled?.cancellationReason).toBe("Cancelled before start");
    expect(cancelled?.finishedAt).not.toBeNull();
    expect(await auditActionsFor(execution.id)).toEqual(
      expect.arrayContaining(["execution.cancellation_requested", "execution.cancelled"]),
    );

    await expect(
      requestExecutionCancellation(db, {
        organizationId: organization.id,
        executionId: execution.id,
        actorUserId: member.id,
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "EXECUTION_FINISHED" });
  });

  it("limits cancellation to the requester and organization administrators", async () => {
    const db = database().database;
    const { owner, member, otherMember, admin, outsider, organization, agent } =
      await setupOrganization();
    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Owned work",
    });

    expect((await getExecutionAccess(db, owner.id, organization.id, execution.id))?.canCancel).toBe(
      true,
    );
    expect((await getExecutionAccess(db, admin.id, organization.id, execution.id))?.canCancel).toBe(
      true,
    );
    expect(
      (await getExecutionAccess(db, member.id, organization.id, execution.id))?.canCancel,
    ).toBe(true);
    expect(
      (await getExecutionAccess(db, otherMember.id, organization.id, execution.id))?.canCancel,
    ).toBe(false);
    expect(
      await getExecutionAccess(db, outsider.id, organization.id, execution.id),
    ).toBeUndefined();

    await expect(
      assertExecutionCancellationAccess(db, otherMember.id, organization.id, execution.id),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      assertExecutionCancellationAccess(db, outsider.id, organization.id, execution.id),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      requestExecutionCancellation(db, {
        organizationId: organization.id,
        executionId: execution.id,
        actorUserId: otherMember.id,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    const requested = await requestExecutionCancellation(db, {
      organizationId: organization.id,
      executionId: execution.id,
      actorUserId: admin.id,
    });
    expect(requested?.cancellationRequestedAt).not.toBeNull();
  });

  it("checks organization membership and agent availability when creating executions", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();

    await db.db.update(agents).set({ status: "paused" }).where(eq(agents.id, agent.id));
    await expect(
      createExecution(db, {
        organizationId: organization.id,
        requestedByUserId: member.id,
        agentId: agent.id,
        task: "Paused agent",
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "AGENT_NOT_ACTIVE" });

    await expect(
      createExecution(db, {
        organizationId: randomUUID(),
        requestedByUserId: member.id,
        agentId: agent.id,
        task: "Foreign organization",
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(
      createExecution(db, {
        organizationId: organization.id,
        requestedByUserId: member.id,
        agentId: randomUUID(),
        task: "Unknown agent",
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("enforces execution constraints in PostgreSQL", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();

    await expect(
      db.db.insert(executions).values({
        organizationId: organization.id,
        agentId: agent.id,
        requestedByUserId: member.id,
        task: "   ",
      }),
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    await expect(
      db.db.insert(executions).values({
        organizationId: organization.id,
        agentId: agent.id,
        requestedByUserId: member.id,
        task: "Invalid failure code",
        status: "failed",
        failureCode: "bad-code",
      }),
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    await expect(
      db.db.insert(executions).values({
        organizationId: organization.id,
        agentId: randomUUID(),
        requestedByUserId: member.id,
        task: "Missing agent",
      }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
  });
});
