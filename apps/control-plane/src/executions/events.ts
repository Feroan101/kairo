import type { HarnessEventEnvelope } from "@kairo/contracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { executionEvents, executions, jobs } from "../db/schema.ts";
import { HttpError } from "../errors.ts";
import { recordAuditEvent } from "../identity/service.ts";
import { isActiveJobStatus, isJobLeaseExpired } from "../jobs/lifecycle.ts";
import { publishLiveExecutionChanged, publishLiveExecutionEvent } from "./live-bus.ts";

export interface ExecutionEventSummary {
  eventId: string;
  type: string;
  schemaVersion: string;
  occurredAt: Date;
  correlationId: string | null;
  causationId: string | null;
  source: {
    component: string;
    instanceId: string | null;
  };
  payload: Record<string, unknown>;
  receivedAt: Date;
}

export interface RecordExecutionEventInput {
  organizationId: string;
  workerId: string;
  jobId: string;
  leaseId: string;
  event: HarnessEventEnvelope;
}

const GENERATION_INTERRUPT_EVENT = "execution.generation.interrupted";
const GENERATION_RESUMED_EVENT = "execution.generation.resumed";

export async function recordExecutionEvent(
  database: Database,
  input: RecordExecutionEventInput,
): Promise<boolean> {
  const result = await database.db.transaction(async (transaction) => {
    const [job] = await transaction
      .select({
        organizationId: jobs.organizationId,
        executionId: jobs.executionId,
        workerId: jobs.workerId,
        leaseId: jobs.leaseId,
        leaseExpiresAt: jobs.leaseExpiresAt,
        status: jobs.status,
        cancellationRequestedAt: jobs.cancellationRequestedAt,
      })
      .from(jobs)
      .where(and(eq(jobs.id, input.jobId), eq(jobs.organizationId, input.organizationId)))
      .limit(1)
      .for("update");

    if (!job || job.workerId !== input.workerId || job.leaseId !== input.leaseId) {
      throw new HttpError(
        409,
        "LEASE_OWNERSHIP_MISMATCH",
        "Worker does not own the lease for this execution event",
      );
    }
    if (!isActiveJobStatus(job.status)) {
      throw new HttpError(
        409,
        "JOB_NOT_ACTIVE",
        "Execution events are only accepted for active jobs",
      );
    }
    if (!job.leaseExpiresAt || isJobLeaseExpired(job)) {
      throw new HttpError(409, "LEASE_EXPIRED", "Job lease has expired");
    }

    const inserted = await transaction
      .insert(executionEvents)
      .values({
        organizationId: input.organizationId,
        executionId: job.executionId,
        jobId: input.jobId,
        workerId: input.workerId,
        eventId: input.event.eventId,
        type: input.event.type,
        schemaVersion: input.event.schemaVersion,
        occurredAt: new Date(input.event.occurredAt),
        correlationId: input.event.correlationId ?? null,
        causationId: input.event.causationId ?? null,
        sourceComponent: input.event.source.component,
        sourceInstanceId: input.event.source.instanceId ?? null,
        payload: input.event.payload,
      })
      .onConflictDoNothing({
        target: [executionEvents.executionId, executionEvents.eventId],
      })
      .returning();

    const eventRow = inserted[0];
    if (!eventRow) {
      return {
        inserted: false,
        executionId: job.executionId,
        transition: undefined as string | undefined,
        event: undefined as ExecutionEventSummary | undefined,
      };
    }

    if (job.cancellationRequestedAt) {
      return {
        inserted: true,
        executionId: job.executionId,
        transition: undefined as string | undefined,
        event: summarizeEventRow(eventRow) as ExecutionEventSummary | undefined,
      };
    }

    let transition: string | undefined;
    if (input.event.type === GENERATION_INTERRUPT_EVENT) {
      await transaction
        .update(jobs)
        .set({ generationInterruptRequestedAt: null, generationInterruptReason: null })
        .where(and(eq(jobs.id, input.jobId), eq(jobs.organizationId, input.organizationId)));
      const updated = await transaction
        .update(executions)
        .set({ status: "waiting_for_user" })
        .where(
          and(
            eq(executions.id, job.executionId),
            eq(executions.organizationId, input.organizationId),
            inArray(executions.status, ["running", "waiting_for_tool"]),
          ),
        )
        .returning({ id: executions.id });
      transition = updated.length > 0 ? "execution.waiting_for_user" : undefined;
    } else if (input.event.type === GENERATION_RESUMED_EVENT) {
      await transaction
        .update(jobs)
        .set({ generationInterruptRequestedAt: null, generationInterruptReason: null })
        .where(and(eq(jobs.id, input.jobId), eq(jobs.organizationId, input.organizationId)));
      const updated = await transaction
        .update(executions)
        .set({ status: "running" })
        .where(
          and(
            eq(executions.id, job.executionId),
            eq(executions.organizationId, input.organizationId),
            eq(executions.status, "waiting_for_user"),
          ),
        )
        .returning({ id: executions.id });
      transition = updated.length > 0 ? "execution.generation_resumed" : undefined;
    }

    return {
      inserted: true,
      executionId: job.executionId,
      transition,
      event: summarizeEventRow(eventRow),
    };
  });

  if (result.transition) {
    await recordAuditEvent(database, {
      action: result.transition,
      actorUserId: null,
      organizationId: input.organizationId,
      targetType: "execution",
      targetId: result.executionId,
    });
  }

  if (result.event) {
    publishLiveExecutionEvent({
      organizationId: input.organizationId,
      executionId: result.executionId,
      event: result.event,
    });
  }
  if (result.transition) {
    publishLiveExecutionChanged({
      organizationId: input.organizationId,
      executionId: result.executionId,
    });
  }

  return result.inserted;
}

type ExecutionEventRow = typeof executionEvents.$inferSelect;

function summarizeEventRow(row: ExecutionEventRow): ExecutionEventSummary {
  return {
    eventId: row.eventId,
    type: row.type,
    schemaVersion: row.schemaVersion,
    occurredAt: row.occurredAt,
    correlationId: row.correlationId,
    causationId: row.causationId,
    source: {
      component: row.sourceComponent,
      instanceId: row.sourceInstanceId,
    },
    payload: row.payload,
    receivedAt: row.receivedAt,
  };
}

export async function listExecutionEvents(
  database: Database,
  organizationId: string,
  executionId: string,
): Promise<ExecutionEventSummary[]> {
  const rows = await database.db
    .select()
    .from(executionEvents)
    .where(
      and(
        eq(executionEvents.organizationId, organizationId),
        eq(executionEvents.executionId, executionId),
      ),
    )
    .orderBy(asc(executionEvents.occurredAt), asc(executionEvents.receivedAt))
    .limit(10_000);

  return rows.map(summarizeEventRow);
}
