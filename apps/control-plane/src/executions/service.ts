import type {
  ExecutionComplexity,
  ExecutionModelSelection,
  ExecutionPlan,
  ExecutionTaskKind,
  HarnessExecutionSpec,
} from "@kairo/contracts";
import { EXECUTION_PLAN_SCHEMA_VERSION } from "@kairo/contracts";
import { Value } from "@sinclair/typebox/value";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { validateAgentConfiguration } from "../agents/configuration.ts";
import { getAgent } from "../agents/service.ts";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import type { Database } from "../db/client.ts";
import { agents, auditEvents, executions, jobs } from "../db/schema.ts";
import { HttpError, notFound } from "../errors.ts";
import { getOrganizationForUser, recordAuditEvent } from "../identity/service.ts";
import { type JobRequirements, JobRequirementsSchema } from "../jobs/requirements.ts";
import {
  DEFAULT_JOB_MAX_ATTEMPTS,
  getJobForExecution,
  requestJobCancellation,
  requestJobGenerationInterrupt,
} from "../jobs/service.ts";
import { assertExecutionCancellationAccess } from "./authorization.ts";
import { normalizeHarnessExecution } from "./harness.ts";
import {
  ACTIVE_EXECUTION_STATUSES,
  assertValidExecutionTransition,
  EXECUTION_TRANSITION_AUDIT_ACTIONS,
  type ExecutionStatus,
  isTerminalExecutionStatus,
} from "./lifecycle.ts";
import { type RouteTaskResult, resolveTaskRoute } from "./routing.ts";

type ExecutionRow = typeof executions.$inferSelect;

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const FAILURE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const STARTER_AGENT_DESCRIPTION = "Automatically created by Kairo for task-only executions.";

export interface ExecutionSummary {
  id: string;
  organizationId: string;
  agentId: string;
  requestedByUserId: string | null;
  status: ExecutionStatus;
  task: string;
  correlationId: string | null;
  executionPlan: ExecutionPlan | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  cancellationRequestedAt: Date | null;
  cancellationReason: string | null;
  failureCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExecutionHarnessSpecSummary {
  execution: ExecutionSummary;
  harnessSpec: HarnessExecutionSpec | null;
}

function summarize(row: ExecutionRow): ExecutionSummary {
  return {
    id: row.id,
    organizationId: row.organizationId,
    agentId: row.agentId,
    requestedByUserId: row.requestedByUserId,
    status: row.status,
    task: row.task,
    correlationId: row.correlationId,
    executionPlan: row.executionPlan,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    cancellationRequestedAt: row.cancellationRequestedAt,
    cancellationReason: row.cancellationReason,
    failureCode: row.failureCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function validationError(message: string): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message);
}

function finishedError(): HttpError {
  return new HttpError(409, "EXECUTION_FINISHED", "Execution is already finished");
}

function toModelSelection(
  candidate: NonNullable<RouteTaskResult["primary"]>,
): ExecutionModelSelection {
  return {
    provider: candidate.provider,
    model: candidate.model,
    providerConnectionId: candidate.providerConnectionId,
    score: candidate.score,
    reason: candidate.reason,
  };
}

function buildExecutionPlan(
  route: RouteTaskResult,
  primary: NonNullable<RouteTaskResult["primary"]>,
  selectedAgentId: string,
): ExecutionPlan {
  return {
    schemaVersion: EXECUTION_PLAN_SCHEMA_VERSION,
    mode: route.mode,
    taskKind: route.taskKind as ExecutionTaskKind,
    complexity: route.analysis.complexity as ExecutionComplexity,
    requiresTools: route.analysis.requiresTools,
    estimatedContextTokens: route.analysis.estimatedContextTokens,
    selectedAgentId,
    primary: toModelSelection(primary),
    fallbacks: route.fallbacks.map(toModelSelection),
    reason: route.reason,
    warnings: route.warnings,
    createdAt: new Date().toISOString(),
  };
}

export interface CreateExecutionInput {
  organizationId: string;
  requestedByUserId: string;
  agentId?: string | undefined;
  manual?:
    | {
        agentId?: string | undefined;
        provider?: string | undefined;
        model?: string | undefined;
        providerConnectionId?: string | undefined;
      }
    | undefined;
  task: string;
  correlationId?: string | null;
  requiredCapabilities?: JobRequirements | undefined;
}

export async function createExecution(
  database: Database,
  input: CreateExecutionInput,
): Promise<ExecutionSummary> {
  const membership = await getOrganizationForUser(
    database,
    input.requestedByUserId,
    input.organizationId,
  );
  if (!membership) {
    throw notFound("Organization not found");
  }

  const task = input.task.trim();
  if (!task) {
    throw validationError("Execution task is required");
  }
  if (task.length > 10000) {
    throw validationError("Execution task is too long");
  }
  if (input.correlationId && !UUID_PATTERN.test(input.correlationId)) {
    throw validationError("Correlation identifier must be a UUID");
  }

  const requiredCapabilities = input.requiredCapabilities ?? {};
  if (!Value.Check(JobRequirementsSchema, requiredCapabilities)) {
    throw validationError("Invalid required capabilities");
  }

  const manual = {
    ...input.manual,
    ...(input.agentId ? { agentId: input.manual?.agentId ?? input.agentId } : {}),
  };
  const hasManualModelSelection = Boolean(
    manual.provider || manual.model || manual.providerConnectionId,
  );
  const hasManualSelection = Boolean(
    manual.agentId || manual.provider || manual.model || manual.providerConnectionId,
  );
  const route = await resolveTaskRoute(database, {
    organizationId: input.organizationId,
    userId: input.requestedByUserId,
    task,
    manual: hasManualSelection ? manual : undefined,
  });
  const primary = route.primary;
  if (!primary) {
    if (hasManualModelSelection) {
      throw new HttpError(
        409,
        "MANUAL_MODEL_UNAVAILABLE",
        route.warnings[0] ?? "Manual model selection is not available",
      );
    }
    throw new HttpError(
      409,
      "NO_AVAILABLE_MODEL",
      "No available model is configured for this organization",
    );
  }

  const resolvedAgent = route.agent
    ? await getAgent(database, input.organizationId, route.agent.id)
    : undefined;
  if (route.agent && !resolvedAgent) {
    throw notFound("Agent not found");
  }
  if (resolvedAgent && resolvedAgent.status !== "active") {
    throw new HttpError(409, "AGENT_NOT_ACTIVE", "Agent is not active");
  }

  const row = await database.db.transaction(async (tx) => {
    let agentId = resolvedAgent?.id;
    let agentConfiguration = resolvedAgent?.configuration;
    if (!agentId || !agentConfiguration) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${input.organizationId} || ':starter-agent'))`,
      );
      const [existing] = await tx
        .select()
        .from(agents)
        .where(
          and(
            eq(agents.organizationId, input.organizationId),
            eq(agents.description, STARTER_AGENT_DESCRIPTION),
            eq(agents.status, "active"),
          ),
        )
        .limit(1);
      let starter = existing;
      if (!starter) {
        const complexity = route.analysis.complexity;
        const starterConfiguration = validateAgentConfiguration({
          modelProvider: primary.provider,
          model: primary.model,
          harnessVersion: "0.1.0",
          providerConnectionId: primary.providerConnectionId ?? undefined,
          systemInstructions: `You are Kairo's ${route.taskKind} execution agent. Complete the user's task carefully and report what you did.`,
          modelSettings: {
            streamResponses: primary.capabilities.streaming,
            timeoutSeconds: 30,
          },
          executionPolicy: {
            maxIterations: complexity === "complex" ? 12 : 8,
            maxModelRequests: complexity === "complex" ? 12 : 8,
            maxToolCalls: route.analysis.requiresTools ? 6 : 0,
            timeoutSeconds: complexity === "complex" ? 300 : 180,
          },
        });
        const [created] = await tx
          .insert(agents)
          .values({
            organizationId: input.organizationId,
            createdByUserId: input.requestedByUserId,
            name: "Kairo Starter Agent",
            description: STARTER_AGENT_DESCRIPTION,
            status: "active",
            configuration: starterConfiguration,
          })
          .returning();
        if (!created) {
          throw new Error("Failed to create starter agent");
        }
        await tx.insert(auditEvents).values({
          action: "agent.created",
          actorUserId: input.requestedByUserId,
          organizationId: input.organizationId,
          targetType: "agent",
          targetId: created.id,
        });
        starter = created;
      }
      agentId = starter.id;
      agentConfiguration = starter.configuration;
    }

    const configuration: AgentConfiguration = {
      ...agentConfiguration,
      modelProvider: primary.provider,
      model: primary.model,
      providerConnectionId: primary.providerConnectionId ?? undefined,
      modelSettings: {
        ...agentConfiguration.modelSettings,
        ...(agentConfiguration.modelSettings?.streamResponses === false
          ? {}
          : { streamResponses: primary.capabilities.streaming }),
      },
    };
    const executionPlan = buildExecutionPlan(route, primary, agentId);
    const harnessSpec = normalizeHarnessExecution(configuration, executionPlan);

    const [execution] = await tx
      .insert(executions)
      .values({
        organizationId: input.organizationId,
        agentId,
        requestedByUserId: input.requestedByUserId,
        task,
        correlationId: input.correlationId ?? null,
        harnessSpec,
        executionPlan,
        status: "queued",
      })
      .returning();
    if (!execution) {
      throw new Error("Failed to create execution");
    }

    const [job] = await tx
      .insert(jobs)
      .values({
        organizationId: input.organizationId,
        executionId: execution.id,
        agentId,
        status: "queued",
        requiredCapabilities,
        maxAttempts: DEFAULT_JOB_MAX_ATTEMPTS,
      })
      .returning({ id: jobs.id });
    if (!job) {
      throw new Error("Failed to create execution job");
    }

    await tx.insert(auditEvents).values([
      {
        action: "execution.created",
        actorUserId: input.requestedByUserId,
        organizationId: input.organizationId,
        targetType: "execution",
        targetId: execution.id,
      },
      {
        action: "execution.analysed",
        actorUserId: input.requestedByUserId,
        organizationId: input.organizationId,
        targetType: "execution",
        targetId: execution.id,
      },
      {
        action: "execution.routed",
        actorUserId: input.requestedByUserId,
        organizationId: input.organizationId,
        targetType: "execution",
        targetId: execution.id,
      },
      {
        action: "job.queued",
        actorUserId: input.requestedByUserId,
        organizationId: input.organizationId,
        targetType: "job",
        targetId: job.id,
      },
    ]);

    return { execution, job };
  });

  return summarize(row.execution);
}

export async function listExecutions(
  database: Database,
  organizationId: string,
): Promise<ExecutionSummary[]> {
  const rows = await database.db
    .select()
    .from(executions)
    .where(eq(executions.organizationId, organizationId))
    .orderBy(executions.createdAt);
  return rows.map(summarize);
}

export async function getExecution(
  database: Database,
  organizationId: string,
  executionId: string,
): Promise<ExecutionSummary | undefined> {
  const [row] = await database.db
    .select()
    .from(executions)
    .where(and(eq(executions.id, executionId), eq(executions.organizationId, organizationId)))
    .limit(1);
  return row ? summarize(row) : undefined;
}

export interface TransitionExecutionInput {
  organizationId: string;
  executionId: string;
  actorUserId: string | null;
  to: ExecutionStatus;
  failureCode?: string;
  reason?: string;
}

export async function transitionExecution(
  database: Database,
  input: TransitionExecutionInput,
): Promise<ExecutionSummary | undefined> {
  const result = await database.db.transaction(async (transaction) => {
    const [current] = await transaction
      .select()
      .from(executions)
      .where(
        and(
          eq(executions.id, input.executionId),
          eq(executions.organizationId, input.organizationId),
        ),
      )
      .limit(1);
    if (!current) {
      return undefined;
    }

    assertValidExecutionTransition(current.status, input.to);

    let failureCode: string | undefined;
    if (input.to === "failed") {
      if (!input.failureCode || !FAILURE_CODE_PATTERN.test(input.failureCode)) {
        throw validationError("Failure code must be an uppercase identifier");
      }
      failureCode = input.failureCode;
    }

    let cancellationReason: string | null | undefined;
    if (input.to === "cancelled" && input.reason !== undefined) {
      const reason = input.reason.trim();
      if (reason.length > 500) {
        throw validationError("Cancellation reason is too long");
      }
      cancellationReason = reason || null;
    }

    const values = {
      status: input.to,
      ...(input.to === "starting" && !current.startedAt ? { startedAt: sql`now()` } : {}),
      ...(input.to === "completed" || input.to === "failed" || input.to === "cancelled"
        ? { finishedAt: sql`now()` }
        : {}),
      ...(failureCode !== undefined ? { failureCode } : {}),
      ...(cancellationReason !== undefined ? { cancellationReason } : {}),
    };

    const [row] = await transaction
      .update(executions)
      .set(values)
      .where(
        and(
          eq(executions.id, input.executionId),
          eq(executions.organizationId, input.organizationId),
          eq(executions.status, current.status),
        ),
      )
      .returning();
    if (!row) {
      throw new HttpError(409, "INVALID_TRANSITION", "Execution changed concurrently");
    }
    return summarize(row);
  });

  if (result) {
    await recordAuditEvent(database, {
      action: EXECUTION_TRANSITION_AUDIT_ACTIONS[input.to],
      actorUserId: input.actorUserId,
      organizationId: input.organizationId,
      targetType: "execution",
      targetId: input.executionId,
    });
  }

  return result;
}

export interface RequestExecutionCancellationInput {
  organizationId: string;
  executionId: string;
  actorUserId: string;
  reason?: string;
}

export async function requestExecutionCancellation(
  database: Database,
  input: RequestExecutionCancellationInput,
): Promise<ExecutionSummary | undefined> {
  await assertExecutionCancellationAccess(
    database,
    input.actorUserId,
    input.organizationId,
    input.executionId,
  );

  let reason: string | null = null;
  if (input.reason !== undefined) {
    reason = input.reason.trim();
    if (reason.length > 500) {
      throw validationError("Cancellation reason is too long");
    }
    if (!reason) {
      reason = null;
    }
  }

  const current = await getExecution(database, input.organizationId, input.executionId);
  if (!current) {
    return undefined;
  }
  if (isTerminalExecutionStatus(current.status)) {
    throw finishedError();
  }
  if (current.cancellationRequestedAt) {
    await requestJobCancellation(database, {
      organizationId: input.organizationId,
      executionId: input.executionId,
      actorUserId: input.actorUserId,
      reason: reason ?? undefined,
    });
    return current;
  }

  const [row] = await database.db
    .update(executions)
    .set({ cancellationRequestedAt: sql`now()`, cancellationReason: reason })
    .where(
      and(
        eq(executions.id, input.executionId),
        eq(executions.organizationId, input.organizationId),
        isNull(executions.cancellationRequestedAt),
        inArray(executions.status, [...ACTIVE_EXECUTION_STATUSES]),
      ),
    )
    .returning();
  if (!row) {
    const latest = await getExecution(database, input.organizationId, input.executionId);
    if (!latest) {
      return undefined;
    }
    if (!latest.cancellationRequestedAt && isTerminalExecutionStatus(latest.status)) {
      throw finishedError();
    }
    await requestJobCancellation(database, {
      organizationId: input.organizationId,
      executionId: input.executionId,
      actorUserId: input.actorUserId,
      reason: reason ?? undefined,
    });
    return latest;
  }

  await recordAuditEvent(database, {
    action: "execution.cancellation_requested",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "execution",
    targetId: input.executionId,
  });

  const cancelled =
    row.status === "queued"
      ? await transitionExecution(database, {
          organizationId: input.organizationId,
          executionId: input.executionId,
          actorUserId: input.actorUserId,
          to: "cancelled",
          reason: reason ?? undefined,
        })
      : await transitionExecution(database, {
          organizationId: input.organizationId,
          executionId: input.executionId,
          actorUserId: input.actorUserId,
          to: "cancelling",
        });

  await requestJobCancellation(database, {
    organizationId: input.organizationId,
    executionId: input.executionId,
    actorUserId: input.actorUserId,
    reason: reason ?? undefined,
  });
  return cancelled ?? summarize(row);
}

export interface RequestGenerationInterruptInput {
  organizationId: string;
  executionId: string;
  actorUserId: string;
  reason?: string;
}

export async function requestGenerationInterrupt(
  database: Database,
  input: RequestGenerationInterruptInput,
): Promise<ExecutionSummary | undefined> {
  await assertExecutionCancellationAccess(
    database,
    input.actorUserId,
    input.organizationId,
    input.executionId,
  );

  const execution = await getExecution(database, input.organizationId, input.executionId);
  if (!execution) {
    return undefined;
  }
  if (isTerminalExecutionStatus(execution.status)) {
    throw finishedError();
  }

  let reason: string | null = null;
  if (input.reason !== undefined) {
    reason = input.reason.trim();
    if (reason.length > 500) {
      throw validationError("Interrupt reason is too long");
    }
    if (!reason) {
      reason = null;
    }
  }

  const interrupt = await requestJobGenerationInterrupt(database, {
    organizationId: input.organizationId,
    executionId: input.executionId,
    reason: reason ?? undefined,
  });
  if (interrupt?.changed) {
    await recordAuditEvent(database, {
      action: "execution.generation_interrupt_requested",
      actorUserId: input.actorUserId,
      organizationId: input.organizationId,
      targetType: "execution",
      targetId: input.executionId,
    });
  }
  return execution;
}

export async function hasActiveJobLease(
  database: Database,
  organizationId: string,
  executionId: string,
): Promise<boolean> {
  const job = await getJobForExecution(database, organizationId, executionId);
  return job !== undefined && job.leaseId !== null && job.workerId !== null;
}
