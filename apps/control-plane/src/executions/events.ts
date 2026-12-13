import type { HarnessEventEnvelope } from "@kairo/contracts";
import { and, asc, eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { executionEvents, jobs } from "../db/schema.ts";
import { HttpError } from "../errors.ts";
import { isActiveJobStatus, isJobLeaseExpired } from "../jobs/lifecycle.ts";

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

export async function recordExecutionEvent(
  database: Database,
  input: RecordExecutionEventInput,
): Promise<boolean> {
  return database.db.transaction(async (transaction) => {
    const [job] = await transaction
      .select({
        organizationId: jobs.organizationId,
        executionId: jobs.executionId,
        workerId: jobs.workerId,
        leaseId: jobs.leaseId,
        leaseExpiresAt: jobs.leaseExpiresAt,
        status: jobs.status,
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
      .returning({ id: executionEvents.id });

    return inserted.length > 0;
  });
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

  return rows.map((row) => ({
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
  }));
}
