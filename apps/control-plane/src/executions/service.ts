import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getAgent } from "../agents/service.ts";
import type { Database } from "../db/client.ts";
import { executions } from "../db/schema.ts";
import { HttpError, notFound } from "../errors.ts";
import { getOrganizationForUser, recordAuditEvent } from "../identity/service.ts";
import { assertExecutionCancellationAccess } from "./authorization.ts";
import {
  ACTIVE_EXECUTION_STATUSES,
  assertValidExecutionTransition,
  EXECUTION_TRANSITION_AUDIT_ACTIONS,
  type ExecutionStatus,
  isTerminalExecutionStatus,
} from "./lifecycle.ts";

type ExecutionRow = typeof executions.$inferSelect;

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const FAILURE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export interface ExecutionSummary {
  id: string;
  organizationId: string;
  agentId: string;
  requestedByUserId: string | null;
  status: ExecutionStatus;
  task: string;
  correlationId: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  cancellationRequestedAt: Date | null;
  cancellationReason: string | null;
  failureCode: string | null;
  createdAt: Date;
  updatedAt: Date;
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

export interface CreateExecutionInput {
  organizationId: string;
  requestedByUserId: string;
  agentId: string;
  task: string;
  correlationId?: string | null;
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

  const agent = await getAgent(database, input.organizationId, input.agentId);
  if (!agent) {
    throw notFound("Agent not found");
  }
  if (agent.status !== "active") {
    throw new HttpError(409, "AGENT_NOT_ACTIVE", "Agent is not active");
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

  const [row] = await database.db
    .insert(executions)
    .values({
      organizationId: input.organizationId,
      agentId: input.agentId,
      requestedByUserId: input.requestedByUserId,
      task,
      correlationId: input.correlationId ?? null,
      status: "queued",
    })
    .returning();
  if (!row) {
    throw new Error("Failed to create execution");
  }

  await recordAuditEvent(database, {
    action: "execution.created",
    actorUserId: input.requestedByUserId,
    organizationId: input.organizationId,
    targetType: "execution",
    targetId: row.id,
  });

  return summarize(row);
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
    return latest;
  }

  await recordAuditEvent(database, {
    action: "execution.cancellation_requested",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "execution",
    targetId: input.executionId,
  });

  if (row.status === "queued") {
    const cancelled = await transitionExecution(database, {
      organizationId: input.organizationId,
      executionId: input.executionId,
      actorUserId: input.actorUserId,
      to: "cancelled",
      reason: reason ?? undefined,
    });
    return cancelled ?? summarize(row);
  }

  return summarize(row);
}
