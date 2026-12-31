import { randomUUID } from "node:crypto";
import { HarnessExecutionInputSchema } from "@kairo/contracts";
import { Value } from "@sinclair/typebox/value";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgent, updateAgent } from "../src/agents/service.ts";
import {
  agents,
  auditEvents,
  executions,
  providerConnections,
  providerModels,
} from "../src/db/schema.ts";
import {
  assertExecutionCancellationAccess,
  getExecutionAccess,
} from "../src/executions/authorization.ts";
import { normalizeHarnessExecution } from "../src/executions/harness.ts";
import { resolveTaskRoute, STARTER_AGENT_MODEL } from "../src/executions/routing.ts";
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
  it("creates queued executions with traceable metadata and snaps the harness spec", async () => {
    const db = database().database;
    const { member, organization, agent } = await setupOrganization();
    const correlationId = randomUUID();
    const expectedSpec = normalizeHarnessExecution(validAgentConfiguration());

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

    const [stored] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, execution.id))
      .limit(1);
    expect(stored?.harnessSpec).toEqual(expectedSpec);
  });

  it("creates task-only executions with an automatic route and starter agent", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    await db.db.update(agents).set({ status: "archived" }).where(eq(agents.id, agent.id));

    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Automatic Routing Provider",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create provider connection");
    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "auto-selected-model",
        displayName: "Auto Selected Model",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "fallback-model",
        displayName: "Fallback Model",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
    ]);

    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      task: "Implement a small API endpoint and run the tests",
    });

    expect(execution.agentId).not.toBe(agent.id);
    expect(execution.executionPlan).toMatchObject({
      mode: "automatic",
      taskKind: "coding",
      primary: {
        provider: "openai",
        model: "auto-selected-model",
        providerConnectionId: connection.id,
      },
    });
    expect(execution.executionPlan?.fallbacks).toEqual([
      expect.objectContaining({ provider: "openai", model: "fallback-model" }),
    ]);

    const [snapshot] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, execution.id))
      .limit(1);
    expect(snapshot?.harnessSpec?.fallbackModels).toEqual([
      expect.objectContaining({ provider: "openai", model: "fallback-model" }),
    ]);

    const [starter] = await db.db
      .select()
      .from(agents)
      .where(eq(agents.id, execution.agentId))
      .limit(1);
    expect(starter?.name).toBe("Kairo Starter Agent");
    expect(execution.executionPlan?.selectedAgentId).toBe(execution.agentId);
    expect(starter?.configuration).toMatchObject({
      modelProvider: "openai",
      model: "kairo-managed",
      systemInstructions: expect.stringContaining("autonomous Kairo agent"),
    });
    expect(starter?.configuration?.providerConnectionId).toBeUndefined();
    expect(snapshot?.harnessSpec?.model).toMatchObject({
      provider: "openai",
      model: "auto-selected-model",
      providerConnectionId: connection.id,
    });
    expect(await auditActionsFor(execution.id)).toEqual(
      expect.arrayContaining(["execution.analysed", "execution.routed"]),
    );
  });

  it("reuses one starter agent for concurrent task-only executions", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    await db.db.update(agents).set({ status: "archived" }).where(eq(agents.id, agent.id));

    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Concurrent Routing Provider",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create provider connection");
    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "concurrent-model",
        displayName: "Concurrent Model",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
    ]);

    const executions = await Promise.all(
      [
        "Implement a small API endpoint",
        "Research three database options",
        "Write a short report about routing",
        "Debug a failing test suite",
        "Summarize the architecture decisions",
        "Build a small worker service",
      ].map((task) =>
        createExecution(db, {
          organizationId: organization.id,
          requestedByUserId: member.id,
          task,
        }),
      ),
    );

    const starterAgentId = executions[0]?.agentId;
    expect(starterAgentId).toBeTruthy();
    for (const execution of executions) {
      expect(execution.agentId).toBe(starterAgentId);
      expect(execution.executionPlan?.selectedAgentId).toBe(starterAgentId);
    }
    const starters = await db.db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.organizationId, organization.id),
          eq(agents.description, "Automatically created by Kairo for task-only executions."),
          eq(agents.status, "active"),
        ),
      );
    expect(starters).toEqual([{ id: starterAgentId }]);
    const starterCreations = await db.db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, organization.id),
          eq(auditEvents.action, "agent.created"),
          eq(auditEvents.targetId, starterAgentId ?? ""),
        ),
      );
    expect(starterCreations).toHaveLength(1);
  });

  it("rejects an unavailable manual model instead of selecting a fallback", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Manual Routing Provider",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create provider connection");
    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "available-model",
        displayName: "Available Model",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
    ]);

    await expect(
      createExecution(db, {
        organizationId: organization.id,
        requestedByUserId: member.id,
        agentId: agent.id,
        manual: { provider: "openai", model: "unavailable-model" },
        task: "Write a short summary",
      }),
    ).rejects.toMatchObject({ code: "MANUAL_MODEL_UNAVAILABLE" });

    await expect(
      createExecution(db, {
        organizationId: organization.id,
        requestedByUserId: member.id,
        agentId: agent.id,
        manual: { providerConnectionId: "99999999-9999-4999-8999-999999999999" },
        task: "Write a short summary",
      }),
    ).rejects.toMatchObject({ code: "MANUAL_MODEL_UNAVAILABLE" });
  });

  it("rejects incompatible manual models explicitly", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Incompatible Manual Provider",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create provider connection");
    await db.db.insert(providerModels).values({
      organizationId: organization.id,
      providerConnectionId: connection.id,
      providerType: "openai",
      modelId: "no-structured-output",
      displayName: "No Structured Output",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: false },
      available: true,
    });

    await expect(
      createExecution(db, {
        organizationId: organization.id,
        requestedByUserId: member.id,
        agentId: agent.id,
        manual: { provider: "openai", model: "no-structured-output" },
        task: "Research and compare three providers, return structured JSON",
      }),
    ).rejects.toMatchObject({
      code: "MANUAL_MODEL_UNAVAILABLE",
      message: expect.stringContaining("does not advertise structured output support"),
    });
  });

  it("does not inherit first-task policy or instructions in the starter agent", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    await db.db.update(agents).set({ status: "archived" }).where(eq(agents.id, agent.id));

    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Starter Isolation Provider",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create provider connection");
    await db.db.insert(providerModels).values({
      organizationId: organization.id,
      providerConnectionId: connection.id,
      providerType: "openai",
      modelId: "starter-model",
      displayName: "Starter Model",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      available: true,
    });

    const coding = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      task: "Implement and test a new endpoint",
    });
    const summary = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      task: "Write a short summary",
    });

    expect(summary.agentId).toBe(coding.agentId);
    const [starter] = await db.db
      .select()
      .from(agents)
      .where(eq(agents.id, coding.agentId))
      .limit(1);
    expect(starter?.configuration?.systemInstructions).toContain("autonomous Kairo agent");
    expect(starter?.configuration?.executionPolicy).toEqual({
      maxIterations: 8,
      maxModelRequests: 8,
      maxToolCalls: 4,
      timeoutSeconds: 120,
    });

    const specs = await db.db
      .select({ id: executions.id, harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(inArray(executions.id, [coding.id, summary.id]));
    const codingSpec = specs.find((row) => row.id === coding.id)?.harnessSpec;
    const summarySpec = specs.find((row) => row.id === summary.id)?.harnessSpec;
    expect(codingSpec?.policy.maxToolCalls).toBe(6);
    expect(codingSpec?.policy.timeoutSeconds).toBe(180);
    expect(summarySpec?.policy.maxToolCalls).toBe(0);
    expect(summarySpec?.policy.timeoutSeconds).toBe(180);
    expect(codingSpec?.systemInstructions).toBe(summarySpec?.systemInstructions);
  });

  it("preserves exact provider connections for same-provider fallbacks", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    await db.db.update(agents).set({ status: "archived" }).where(eq(agents.id, agent.id));

    const [primaryConnection, fallbackConnection] = await db.db
      .insert(providerConnections)
      .values([
        {
          organizationId: organization.id,
          createdByUserId: owner.id,
          type: "openai",
          name: "Primary Connection",
          status: "active",
          credentialCiphertext: "encrypted-primary",
          validationStatus: "valid",
          baseUrl: "https://primary.example.com",
        },
        {
          organizationId: organization.id,
          createdByUserId: owner.id,
          type: "openai",
          name: "Fallback Connection",
          status: "active",
          credentialCiphertext: "encrypted-fallback",
          validationStatus: "valid",
          baseUrl: "https://fallback.example.com",
        },
      ])
      .returning();
    if (!primaryConnection || !fallbackConnection) {
      throw new Error("Failed to create provider connections");
    }
    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: primaryConnection.id,
        providerType: "openai",
        modelId: "model-a",
        displayName: "Model A",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
      {
        organizationId: organization.id,
        providerConnectionId: fallbackConnection.id,
        providerType: "openai",
        modelId: "model-b",
        displayName: "Model B",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
    ]);

    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      task: "Implement and test a new endpoint",
    });
    const [snapshot] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, execution.id))
      .limit(1);

    expect(snapshot?.harnessSpec?.model.providerConnectionId).toBe(
      execution.executionPlan?.primary.providerConnectionId,
    );
    expect(snapshot?.harnessSpec?.model.providerConnectionId).toBeTruthy();
    const fallback = snapshot?.harnessSpec?.fallbackModels?.[0];
    expect(fallback?.providerConnectionId).toBe(
      execution.executionPlan?.fallbacks[0]?.providerConnectionId,
    );
    expect(fallback?.providerConnectionId).not.toBe(
      snapshot?.harnessSpec?.model.providerConnectionId,
    );
  });

  it("preserves automatic fallbacks when prioritizing an agent's configured model", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization();
    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Fallback Routing Provider",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create provider connection");
    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "model-a",
        displayName: "Model A",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "model-b",
        displayName: "Model B",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
    ]);
    await db.db
      .update(agents)
      .set({
        configuration: {
          ...agent.configuration,
          modelProvider: "openai",
          model: "model-b",
          providerConnectionId: connection.id,
        },
      })
      .where(eq(agents.id, agent.id));

    const route = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement and test a new endpoint",
    });

    expect(route.mode).toBe("automatic");
    expect(route.primary?.model).toBe("model-b");
    expect(route.fallbacks).toEqual([expect.objectContaining({ model: "model-a" })]);
  });

  it("excludes disabled and incompatible models from automatic routes and returns no manual fallbacks", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    await db.db.update(agents).set({ status: "archived" }).where(eq(agents.id, agent.id));

    const [activeConnection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Active Routing Connection",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    const [disabledConnection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Disabled Routing Connection",
        status: "disabled",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!activeConnection || !disabledConnection) {
      throw new Error("Failed to create routing connections");
    }

    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: disabledConnection.id,
        providerType: "openai",
        modelId: "disabled-model",
        displayName: "Disabled Model",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
      {
        organizationId: organization.id,
        providerConnectionId: activeConnection.id,
        providerType: "openai",
        modelId: "no-tools-model",
        displayName: "No Tools Model",
        capabilities: { streaming: true, toolCalls: false, structuredOutput: true },
        available: true,
      },
      {
        organizationId: organization.id,
        providerConnectionId: activeConnection.id,
        providerType: "openai",
        modelId: "no-structured-model",
        displayName: "No Structured Model",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: false },
        available: true,
      },
      ...["capable-a", "capable-b"].map((modelId) => ({
        organizationId: organization.id,
        providerConnectionId: activeConnection.id,
        providerType: "openai" as const,
        modelId,
        displayName: modelId,
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      })),
    ]);

    const codingRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement and test a new API endpoint",
    });
    const codingModels = [
      codingRoute.primary?.model,
      ...codingRoute.fallbacks.map((candidate) => candidate.model),
    ];
    expect(codingRoute.compatible).toBe(true);
    expect(codingModels).toHaveLength(3);
    expect(codingModels).not.toContain("disabled-model");
    expect(codingModels).not.toContain("no-tools-model");

    const researchRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Research and compare three providers, return structured JSON",
    });
    const researchModels = [
      researchRoute.primary?.model,
      ...researchRoute.fallbacks.map((candidate) => candidate.model),
    ];
    expect(researchModels).toContain("capable-a");
    expect(researchModels).not.toContain("disabled-model");
    expect(researchModels).not.toContain("no-structured-model");

    const manualRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement and test a new API endpoint",
      manual: { model: "capable-a" },
    });
    expect(manualRoute).toMatchObject({ mode: "manual", compatible: true, fallbacks: [] });
    expect(manualRoute.primary?.model).toBe("capable-a");

    const disabledManual = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement and test a new API endpoint",
      manual: { model: "disabled-model" },
    });
    expect(disabledManual).toMatchObject({
      mode: "manual",
      compatible: false,
      primary: null,
      fallbacks: [],
    });
    expect(disabledManual.reason).toContain("Provider connection is disabled.");

    const manualExecution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      manual: { model: "capable-a" },
      task: "Implement and test a new API endpoint",
    });
    expect(manualExecution.executionPlan?.fallbacks).toEqual([]);
    const [manualSnapshot] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, manualExecution.id))
      .limit(1);
    expect(manualSnapshot?.harnessSpec?.fallbackModels ?? []).toEqual([]);
  });

  it("keeps starter agents out of automatic selection and validates configured-model synthesis", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();
    await db.db.update(agents).set({ status: "archived" }).where(eq(agents.id, agent.id));

    const [activeConnection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Starter Routing Connection",
        status: "active",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    const [disabledConnection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Starter Disabled Connection",
        status: "disabled",
        credentialCiphertext: "encrypted-test-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!activeConnection || !disabledConnection) {
      throw new Error("Failed to create starter routing connections");
    }
    await db.db.insert(providerModels).values({
      organizationId: organization.id,
      providerConnectionId: activeConnection.id,
      providerType: "openai",
      modelId: "discovered-model",
      displayName: "Discovered Model",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      available: true,
    });

    const starterExecution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      task: "Implement a small API endpoint and run the tests",
    });
    const starterId = starterExecution.agentId;
    expect(starterId).not.toBe(agent.id);

    await db.db.update(agents).set({ status: "active" }).where(eq(agents.id, agent.id));
    const automaticRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement a small API endpoint and run the tests",
    });
    expect(automaticRoute.agent?.id).toBe(agent.id);

    const starterRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement another endpoint",
      manual: { agentId: starterId },
    });
    expect(starterRoute.agent?.id).toBe(starterId);
    expect(
      starterRoute.warnings.some((warning) => warning.includes("Agent model is unavailable")),
    ).toBe(false);
    expect(starterRoute.primary?.model).not.toBe(STARTER_AGENT_MODEL);

    await db.db
      .update(agents)
      .set({
        configuration: {
          ...agent.configuration,
          modelProvider: "openai",
          model: "undiscovered-on-disabled",
          providerConnectionId: disabledConnection.id,
        },
      })
      .where(eq(agents.id, agent.id));
    const disabledConfiguredRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement and test a new API endpoint",
      manual: { agentId: agent.id },
    });
    expect(disabledConfiguredRoute.primary?.model).not.toBe("undiscovered-on-disabled");

    await db.db
      .update(agents)
      .set({
        configuration: {
          ...agent.configuration,
          modelProvider: "openai",
          model: "configured-only-model",
          providerConnectionId: activeConnection.id,
        },
      })
      .where(eq(agents.id, agent.id));
    await db.db
      .update(providerModels)
      .set({ available: false })
      .where(eq(providerModels.providerConnectionId, activeConnection.id));
    const synthesizedRoute = await resolveTaskRoute(db, {
      organizationId: organization.id,
      userId: owner.id,
      task: "Implement and test a new API endpoint",
      manual: { agentId: agent.id },
    });
    expect(synthesizedRoute.primary).toMatchObject({
      model: "configured-only-model",
      providerConnectionId: activeConnection.id,
    });
    expect(
      synthesizedRoute.warnings.some((warning) =>
        warning.includes("provider discovery is unavailable"),
      ),
    ).toBe(true);
  });

  it("keeps the harness spec snapshot stable after agent configuration changes", async () => {
    const db = database().database;
    const { owner, member, organization, agent } = await setupOrganization();

    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: member.id,
      agentId: agent.id,
      task: "Use the original harness spec",
    });

    const [before] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, execution.id))
      .limit(1);
    const expectedSpec = normalizeHarnessExecution(validAgentConfiguration());
    expect(before?.harnessSpec).toEqual(expectedSpec);

    await expect(
      updateAgent(db, {
        organizationId: organization.id,
        agentId: agent.id,
        actorUserId: member.id,
        configuration: validAgentConfiguration(),
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: "FORBIDDEN" });

    await updateAgent(db, {
      organizationId: organization.id,
      agentId: agent.id,
      actorUserId: owner.id,
      configuration: {
        ...validAgentConfiguration(),
        model: "gpt-5-mini",
        systemInstructions: "Changed after execution creation.",
        modelSettings: {
          ...validAgentConfiguration().modelSettings,
          temperature: 0.9,
          streamResponses: false,
        },
      },
    });

    const [after] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, execution.id))
      .limit(1);
    expect(after?.harnessSpec).toEqual(expectedSpec);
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

  it("moves running executions into cancelling and records cancellation requests", async () => {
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
    expect(requested?.status).toBe("cancelling");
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

  it("passes configured tool permissions through the harness execution spec", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization();
    const configuration = {
      ...validAgentConfiguration(),
      tools: [{ name: "run_command", allowed: true, permissions: ["command.execute"] }],
      grantedPermissions: ["command.execute"],
    };
    await updateAgent(db, {
      organizationId: organization.id,
      agentId: agent.id,
      actorUserId: owner.id,
      configuration,
    });

    const execution = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: owner.id,
      agentId: agent.id,
      task: "Run tests with shell",
    });

    const [row] = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(eq(executions.id, execution.id));
    expect(row?.harnessSpec?.tools).toEqual([
      { name: "run_command", allowed: true, permissions: ["command.execute"] },
    ]);
    expect(row?.harnessSpec?.grantedPermissions).toEqual(["command.execute"]);
    expect(
      Value.Check(HarnessExecutionInputSchema, {
        schemaVersion: "1.0.0",
        jobId: randomUUID(),
        organizationId: organization.id,
        executionId: execution.id,
        agentId: agent.id,
        attempt: 1,
        correlationId: null,
        task: execution.task,
        execution: row?.harnessSpec,
      }),
    ).toBe(true);
  });

  it("honors manual model selection without mutating stored agent configuration or tool permissions", async () => {
    const db = database().database;
    const { owner, organization, agent } = await setupOrganization();
    const storedTools = [{ name: "run_command", allowed: true, permissions: ["command.execute"] }];
    const baseConfiguration = {
      ...validAgentConfiguration(),
      modelProvider: "openai",
      model: "agent-configured-model",
      providerConnectionId: undefined,
      tools: storedTools,
      grantedPermissions: ["command.execute"],
    };
    await updateAgent(db, {
      organizationId: organization.id,
      agentId: agent.id,
      actorUserId: owner.id,
      configuration: baseConfiguration,
    });

    const [connection] = await db.db
      .insert(providerConnections)
      .values({
        organizationId: organization.id,
        createdByUserId: owner.id,
        type: "openai",
        name: "Manual Override Provider",
        status: "active",
        credentialCiphertext: "encrypted-manual-credential",
        validationStatus: "valid",
      })
      .returning();
    if (!connection) throw new Error("Failed to create manual provider connection");
    await db.db.insert(providerModels).values([
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "manual-model-a",
        displayName: "Manual Model A",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
      {
        organizationId: organization.id,
        providerConnectionId: connection.id,
        providerType: "openai",
        modelId: "manual-model-b",
        displayName: "Manual Model B",
        capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
        available: true,
      },
    ]);

    const first = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: owner.id,
      agentId: agent.id,
      task: "Summarize deployment notes for the team",
      manual: {
        provider: "openai",
        model: "manual-model-a",
        providerConnectionId: connection.id,
      },
    });
    const second = await createExecution(db, {
      organizationId: organization.id,
      requestedByUserId: owner.id,
      agentId: agent.id,
      task: "Summarize the architecture overview",
      manual: { agentId: agent.id, provider: "openai", model: "manual-model-b" },
    });

    expect(first.agentId).toBe(agent.id);
    expect(first.executionPlan?.mode).toBe("manual");
    expect(first.executionPlan?.primary?.model).toBe("manual-model-a");
    expect(first.executionPlan?.fallbacks).toEqual([]);
    expect(second.executionPlan?.mode).toBe("manual");
    expect(second.executionPlan?.primary?.model).toBe("manual-model-b");

    const snapshots = await db.db
      .select({ harnessSpec: executions.harnessSpec })
      .from(executions)
      .where(inArray(executions.id, [first.id, second.id]));
    expect(snapshots).toHaveLength(2);
    for (const snapshot of snapshots) {
      expect(snapshot.harnessSpec?.model.model).toMatch(/^manual-model-[ab]$/);
      expect(snapshot.harnessSpec?.model.provider).toBe("openai");
      expect(snapshot.harnessSpec?.model.providerConnectionId).toBe(connection.id);
      expect(snapshot.harnessSpec?.tools).toEqual(storedTools);
      expect(snapshot.harnessSpec?.grantedPermissions).toEqual(["command.execute"]);
    }

    const [storedAgent] = await db.db
      .select({ configuration: agents.configuration })
      .from(agents)
      .where(eq(agents.id, agent.id));
    expect(storedAgent?.configuration.model).toBe("agent-configured-model");
    expect(storedAgent?.configuration.tools).toEqual(storedTools);
    expect(storedAgent?.configuration.providerConnectionId).toBeUndefined();
  });
});
