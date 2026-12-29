import { randomUUID } from "node:crypto";
import type { ExecutionPlan, HarnessExecutionSpec, WorkerCapabilities } from "@kairo/contracts";
import { and, count, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import type { Database } from "../db/client.ts";
import { agents, executions, jobs, workers } from "../db/schema.ts";
import { HttpError, notFound } from "../errors.ts";
import { normalizeHarnessExecution } from "../executions/harness.ts";
import {
  EXECUTION_TRANSITION_AUDIT_ACTIONS,
  type ExecutionStatus,
} from "../executions/lifecycle.ts";
import { recordAuditEvent } from "../identity/service.ts";
import {
  ACTIVE_JOB_STATUSES,
  assertValidJobTransition,
  isActiveJobStatus,
  isJobLeaseExpired,
  isTerminalJobStatus,
  JOB_TRANSITION_AUDIT_ACTIONS,
  type JobStatus,
} from "./lifecycle.ts";
import type { JobRequirements } from "./requirements.ts";

type JobRow = typeof jobs.$inferSelect;
type Transaction = Parameters<Parameters<Database["db"]["transaction"]>[0]>[0];

export const DEFAULT_JOB_LEASE_DURATION_SECONDS = 60;
export const DEFAULT_JOB_MAX_ATTEMPTS = 3;

const FAILURE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export interface JobSummary {
  id: string;
  organizationId: string;
  executionId: string;
  agentId: string;
  status: JobStatus;
  requiredCapabilities: JobRequirements;
  workerId: string | null;
  leaseId: string | null;
  attempt: number;
  maxAttempts: number;
  leaseExpiresAt: Date | null;
  lastLeaseRenewedAt: Date | null;
  claimedAt: Date | null;
  acceptedAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  cancellationRequestedAt: Date | null;
  cancellationReason: string | null;
  generationInterruptRequestedAt: Date | null;
  generationInterruptReason: string | null;
  failureCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobAssignment {
  job: JobSummary;
  task: string;
  correlationId: string | null;
  agentConfiguration: AgentConfiguration;
  harnessSpec: HarnessExecutionSpec;
  executionPlan: ExecutionPlan | null;
  credentialInjectionAllowed: boolean;
}

export interface JobExecutionContext {
  organizationId: string;
  workerId: string;
  connectionId: string;
}

export interface ClaimJobInput extends JobExecutionContext {
  jobId?: string | undefined;
  leaseDurationSeconds?: number | undefined;
  now?: Date | undefined;
}

export interface RenewJobLeaseInput extends JobExecutionContext {
  jobId: string;
  leaseId: string;
  leaseDurationSeconds?: number | undefined;
  now?: Date | undefined;
}

export interface ReportJobStatusInput extends JobExecutionContext {
  jobId: string;
  leaseId: string;
  to: JobStatus;
  failureCode?: string | undefined;
  reason?: string | undefined;
  retryable?: boolean | undefined;
  now?: Date | undefined;
}

export interface JobStatusChange {
  job: JobSummary;
  changed: boolean;
  retried?: boolean;
  retryExhausted?: boolean;
}

export interface ExpiredJobResult {
  job: JobSummary;
  previousWorkerId: string;
  outcome: "requeued" | "failed" | "cancelled";
}

function validationError(message: string): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message);
}

function normalizeReason(reason: string | undefined): string | null {
  if (reason === undefined) {
    return null;
  }
  const trimmed = reason.trim();
  if (trimmed.length > 500) {
    throw validationError("Job reason is too long");
  }
  return trimmed || null;
}

function normalizeFailureCode(failureCode: string | undefined): string {
  if (!failureCode || !FAILURE_CODE_PATTERN.test(failureCode)) {
    throw validationError("Failure code must be an uppercase identifier");
  }
  return failureCode;
}

function summarize(row: JobRow): JobSummary {
  return {
    id: row.id,
    organizationId: row.organizationId,
    executionId: row.executionId,
    agentId: row.agentId,
    status: row.status,
    requiredCapabilities: row.requiredCapabilities,
    workerId: row.workerId,
    leaseId: row.leaseId,
    attempt: row.attempt,
    maxAttempts: row.maxAttempts,
    leaseExpiresAt: row.leaseExpiresAt,
    lastLeaseRenewedAt: row.lastLeaseRenewedAt,
    claimedAt: row.claimedAt,
    acceptedAt: row.acceptedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    cancellationRequestedAt: row.cancellationRequestedAt,
    cancellationReason: row.cancellationReason,
    generationInterruptRequestedAt: row.generationInterruptRequestedAt,
    generationInterruptReason: row.generationInterruptReason,
    failureCode: row.failureCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function sqlTimestamp(value: Date): ReturnType<typeof sql> {
  return sql`${value.toISOString()}::timestamptz`;
}

function leaseExpiry(
  now: Date,
  leaseDurationSeconds: number | undefined = DEFAULT_JOB_LEASE_DURATION_SECONDS,
): Date {
  return new Date(now.getTime() + Math.max(1, leaseDurationSeconds) * 1000);
}

function requireLeaseDuration(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_JOB_LEASE_DURATION_SECONDS;
  }
  if (!Number.isFinite(value) || value <= 0) {
    throw validationError("Lease duration must be positive");
  }
  return value;
}

async function activeJobCount(tx: Transaction, workerId: string): Promise<number> {
  const [row] = await tx
    .select({ value: count() })
    .from(jobs)
    .where(and(eq(jobs.workerId, workerId), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])));
  return Number(row?.value ?? 0);
}

async function syncWorkerActiveJobs(tx: Transaction, workerId: string): Promise<void> {
  const active = await activeJobCount(tx, workerId);
  await tx.update(workers).set({ activeExecutions: active }).where(eq(workers.id, workerId));
}

type ExecutionStatusChange = keyof typeof EXECUTION_TRANSITION_AUDIT_ACTIONS;

async function updateExecutionForJob(
  tx: Transaction,
  job: JobRow,
  to: JobStatus,
  input: {
    failureCode?: string;
    reason?: string | null;
    now: Date;
    sourceJobStatus?: JobStatus;
  },
): Promise<ExecutionStatusChange | undefined> {
  if (to === "claimed") {
    const updated = await tx
      .update(executions)
      .set({
        status: "starting",
        startedAt: sql`coalesce(${executions.startedAt}, ${sqlTimestamp(input.now)})`,
      })
      .where(
        and(
          eq(executions.id, job.executionId),
          eq(executions.organizationId, job.organizationId),
          inArray(executions.status, ["queued", "analysing", "routing"]),
        ),
      )
      .returning({ id: executions.id });
    return updated.length > 0 ? "starting" : undefined;
  }

  if (to === "accepted") {
    return undefined;
  }

  if (to === "running") {
    const updated = await tx
      .update(executions)
      .set({
        status: "running",
        startedAt: sql`coalesce(${executions.startedAt}, ${sqlTimestamp(input.now)})`,
      })
      .where(
        and(
          eq(executions.id, job.executionId),
          eq(executions.organizationId, job.organizationId),
          inArray(executions.status, [
            "queued",
            "analysing",
            "routing",
            "starting",
            "recovering",
            "waiting_for_tool",
            "waiting_for_user",
          ]),
        ),
      )
      .returning({ id: executions.id });
    return updated.length > 0 ? "running" : undefined;
  }

  const cancellationSources: ExecutionStatus[] =
    input.sourceJobStatus === "queued"
      ? ["queued", "analysing", "routing", "starting", "recovering"]
      : [
          "queued",
          "analysing",
          "routing",
          "starting",
          "running",
          "waiting_for_tool",
          "waiting_for_user",
          "cancelling",
          "recovering",
        ];
  const sources: ExecutionStatus[] =
    to === "completed"
      ? ["starting", "running", "recovering", "waiting_for_tool", "waiting_for_user"]
      : to === "failed"
        ? [
            "queued",
            "analysing",
            "routing",
            "starting",
            "running",
            "waiting_for_tool",
            "waiting_for_user",
            "recovering",
          ]
        : cancellationSources;
  const values =
    to === "completed"
      ? { status: "completed" as const, finishedAt: sqlTimestamp(input.now) }
      : to === "failed"
        ? {
            status: "failed" as const,
            finishedAt: sqlTimestamp(input.now),
            failureCode: input.failureCode,
          }
        : {
            status: "cancelled" as const,
            finishedAt: sqlTimestamp(input.now),
            cancellationRequestedAt: sql`coalesce(${executions.cancellationRequestedAt}, ${sqlTimestamp(input.now)})`,
            cancellationReason: input.reason ?? null,
          };

  const updated = await tx
    .update(executions)
    .set(values)
    .where(
      and(
        eq(executions.id, job.executionId),
        eq(executions.organizationId, job.organizationId),
        inArray(executions.status, sources),
      ),
    )
    .returning({ id: executions.id });
  return updated.length > 0 ? (to as ExecutionStatusChange) : undefined;
}

async function recordExecutionTransition(
  database: Database,
  job: JobRow,
  transition: ExecutionStatusChange | undefined,
): Promise<void> {
  if (!transition) {
    return;
  }
  await recordAuditEvent(database, {
    action: EXECUTION_TRANSITION_AUDIT_ACTIONS[transition],
    actorUserId: null,
    organizationId: job.organizationId,
    targetType: "execution",
    targetId: job.executionId,
  });
}

async function recordJobTransition(database: Database, job: JobRow, action: string): Promise<void> {
  await recordAuditEvent(database, {
    action,
    actorUserId: null,
    organizationId: job.organizationId,
    targetType: "job",
    targetId: job.id,
  });
}

async function lockWorkerForJob(
  tx: Transaction,
  input: JobExecutionContext,
): Promise<typeof workers.$inferSelect> {
  const [worker] = await tx
    .select()
    .from(workers)
    .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
    .for("update")
    .limit(1);

  if (!worker) {
    throw notFound("Worker not found");
  }
  if (worker.status !== "online" || worker.connectionId !== input.connectionId) {
    throw new HttpError(409, "WORKER_CONNECTION_STALE", "Worker connection is no longer active");
  }

  return worker;
}

function assertLeaseOwnership(job: JobRow, input: { workerId: string; leaseId: string }): void {
  if (job.workerId !== input.workerId || job.leaseId !== input.leaseId) {
    throw new HttpError(409, "LEASE_OWNERSHIP_MISMATCH", "Worker does not own this job lease");
  }
}

export async function getJobForExecution(
  database: Database,
  organizationId: string,
  executionId: string,
): Promise<JobSummary | undefined> {
  const [row] = await database.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.organizationId, organizationId), eq(jobs.executionId, executionId)))
    .limit(1);
  return row ? summarize(row) : undefined;
}

export async function listJobs(database: Database, organizationId: string): Promise<JobSummary[]> {
  const rows = await database.db
    .select()
    .from(jobs)
    .where(eq(jobs.organizationId, organizationId))
    .orderBy(jobs.createdAt);
  return rows.map(summarize);
}

export async function getJob(
  database: Database,
  organizationId: string,
  jobId: string,
): Promise<JobSummary | undefined> {
  const [row] = await database.db
    .select()
    .from(jobs)
    .where(and(eq(jobs.id, jobId), eq(jobs.organizationId, organizationId)))
    .limit(1);
  return row ? summarize(row) : undefined;
}

function capabilitiesMatchSql(
  requirements: typeof jobs.requiredCapabilities,
  capabilities: WorkerCapabilities,
): ReturnType<typeof sql>[] {
  const runtime = capabilities.runtime;
  const labels = capabilities.labels ?? {};
  return [
    runtime
      ? sql`(coalesce(${requirements}->>'runtime', '') = '' or ${requirements}->>'runtime' = ${runtime})`
      : sql`coalesce(${requirements}->>'runtime', '') = ''`,
    sql`coalesce(${requirements}->'labels', '{}'::jsonb) <@ ${JSON.stringify(labels)}::jsonb`,
  ];
}

export async function claimJob(
  database: Database,
  input: ClaimJobInput,
): Promise<JobAssignment | undefined> {
  const now = input.now ?? new Date();
  const leaseDurationSeconds = requireLeaseDuration(input.leaseDurationSeconds);

  const result = await database.db.transaction(async (tx) => {
    const worker = await lockWorkerForJob(tx, input);
    const active = await activeJobCount(tx, worker.id);
    const maxConcurrent = worker.capabilities.maxConcurrentExecutions ?? 1;
    if (active >= maxConcurrent) {
      return undefined;
    }

    const conditions = [
      eq(jobs.organizationId, input.organizationId),
      eq(jobs.status, "queued"),
      isNull(jobs.cancellationRequestedAt),
      inArray(executions.status, ["queued", "starting", "recovering"]),
      ...(input.jobId ? [eq(jobs.id, input.jobId)] : []),
      ...capabilitiesMatchSql(jobs.requiredCapabilities, worker.capabilities),
    ];

    const [candidate] = await tx
      .select({
        job: jobs,
        task: executions.task,
        correlationId: executions.correlationId,
        agentConfiguration: agents.configuration,
        harnessSpec: executions.harnessSpec,
        executionPlan: executions.executionPlan,
      })
      .from(jobs)
      .innerJoin(executions, eq(jobs.executionId, executions.id))
      .innerJoin(agents, eq(jobs.agentId, agents.id))
      .where(and(...conditions))
      .orderBy(jobs.createdAt)
      .for("update", { of: jobs, skipLocked: true })
      .limit(1);

    if (!candidate) {
      return undefined;
    }

    const leaseId = randomUUID();
    const [updated] = await tx
      .update(jobs)
      .set({
        status: "claimed",
        workerId: worker.id,
        leaseId,
        attempt: sql`${jobs.attempt} + 1`,
        leaseExpiresAt: leaseExpiry(now, leaseDurationSeconds),
        lastLeaseRenewedAt: now,
        claimedAt: now,
        acceptedAt: null,
        startedAt: null,
        finishedAt: null,
        cancellationRequestedAt: null,
        cancellationReason: null,
        generationInterruptRequestedAt: null,
        generationInterruptReason: null,
        failureCode: null,
      })
      .where(and(eq(jobs.id, candidate.job.id), eq(jobs.status, "queued")))
      .returning();

    if (!updated) {
      throw new HttpError(409, "JOB_CLAIM_CONFLICT", "Job was claimed concurrently");
    }

    const executionTransition = await updateExecutionForJob(tx, updated, "claimed", {
      now,
    });
    await syncWorkerActiveJobs(tx, worker.id);

    return {
      assignment: {
        job: summarize(updated),
        task: candidate.task,
        correlationId: candidate.correlationId,
        agentConfiguration: candidate.agentConfiguration,
        harnessSpec:
          candidate.harnessSpec ?? normalizeHarnessExecution(candidate.agentConfiguration),
        executionPlan: candidate.executionPlan,
        credentialInjectionAllowed: worker.capabilities.credentialInjection === true,
      },
      row: updated,
      executionTransition,
    };
  });

  if (!result) {
    return undefined;
  }

  await recordJobTransition(database, result.row, JOB_TRANSITION_AUDIT_ACTIONS.claimed);
  await recordExecutionTransition(database, result.row, result.executionTransition);
  return result.assignment;
}

export async function renewJobLease(
  database: Database,
  input: RenewJobLeaseInput,
): Promise<JobSummary> {
  const now = input.now ?? new Date();
  const leaseDurationSeconds = requireLeaseDuration(input.leaseDurationSeconds);

  const result = await database.db.transaction(async (tx) => {
    await lockWorkerForJob(tx, input);
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, input.jobId), eq(jobs.organizationId, input.organizationId)))
      .for("update")
      .limit(1);

    if (!job) {
      throw notFound("Job not found");
    }
    assertLeaseOwnership(job, input);
    if (!isActiveJobStatus(job.status)) {
      throw new HttpError(409, "JOB_NOT_ACTIVE", "Job is not active");
    }
    if (isJobLeaseExpired(job, now)) {
      throw new HttpError(409, "LEASE_EXPIRED", "Job lease has expired");
    }
    if (!job.leaseId) {
      throw new HttpError(409, "JOB_NOT_ACTIVE", "Job has no active lease");
    }

    const [updated] = await tx
      .update(jobs)
      .set({
        leaseExpiresAt: leaseExpiry(now, leaseDurationSeconds),
        lastLeaseRenewedAt: now,
      })
      .where(
        and(
          eq(jobs.id, input.jobId),
          eq(jobs.organizationId, input.organizationId),
          eq(jobs.workerId, input.workerId),
          eq(jobs.leaseId, input.leaseId),
        ),
      )
      .returning();
    if (!updated) {
      throw new HttpError(409, "LEASE_RENEWAL_CONFLICT", "Job lease changed concurrently");
    }

    return updated;
  });

  await recordJobTransition(database, result, "job.lease_renewed");
  return summarize(result);
}

export async function reportJobStatus(
  database: Database,
  input: ReportJobStatusInput,
): Promise<JobStatusChange> {
  const now = input.now ?? new Date();
  type Result = {
    row: JobRow;
    changed: boolean;
    executionTransition: ExecutionStatusChange | undefined;
    retried: boolean;
    retryExhausted: boolean;
  };

  const result = await database.db.transaction(async (tx): Promise<Result> => {
    await lockWorkerForJob(tx, input);
    const [job] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.id, input.jobId), eq(jobs.organizationId, input.organizationId)))
      .for("update")
      .limit(1);

    if (!job) {
      throw notFound("Job not found");
    }
    assertLeaseOwnership(job, input);

    if (job.status === input.to) {
      return {
        row: job,
        changed: false,
        executionTransition: undefined,
        retried: false,
        retryExhausted: false,
      };
    }
    if (isTerminalJobStatus(job.status)) {
      throw new HttpError(
        409,
        "INVALID_TRANSITION",
        `Cannot transition job from ${job.status} to ${input.to}`,
      );
    }
    if (isJobLeaseExpired(job, now)) {
      throw new HttpError(409, "LEASE_EXPIRED", "Job lease has expired");
    }
    assertValidJobTransition(job.status, input.to);

    const reason = input.to === "cancelled" ? normalizeReason(input.reason) : null;
    const failureCode = input.to === "failed" ? normalizeFailureCode(input.failureCode) : undefined;
    const retryable = input.to === "failed" && input.retryable === true;
    const shouldRetry = retryable && !job.cancellationRequestedAt && job.attempt < job.maxAttempts;
    const retryExhausted = retryable && job.attempt >= job.maxAttempts;

    const ownership = and(
      eq(jobs.id, job.id),
      eq(jobs.status, job.status),
      eq(jobs.workerId, input.workerId),
      eq(jobs.leaseId, input.leaseId),
    );

    if (shouldRetry) {
      const [updated] = await tx
        .update(jobs)
        .set({
          status: "queued",
          workerId: null,
          leaseId: null,
          leaseExpiresAt: null,
          claimedAt: null,
          acceptedAt: null,
          startedAt: null,
          lastLeaseRenewedAt: null,
          failureCode: null,
          generationInterruptRequestedAt: null,
          generationInterruptReason: null,
        })
        .where(ownership)
        .returning();
      if (!updated) {
        throw new HttpError(409, "JOB_UPDATE_CONFLICT", "Job changed concurrently");
      }

      const recovering = await tx
        .update(executions)
        .set({ status: "recovering" })
        .where(
          and(
            eq(executions.id, job.executionId),
            eq(executions.organizationId, job.organizationId),
            inArray(executions.status, ["running", "waiting_for_tool", "waiting_for_user"]),
          ),
        )
        .returning({ id: executions.id });
      await syncWorkerActiveJobs(tx, input.workerId);

      return {
        row: updated,
        changed: true,
        executionTransition: recovering.length > 0 ? "recovering" : undefined,
        retried: true,
        retryExhausted: false,
      };
    }

    const terminal = isTerminalJobStatus(input.to);
    const [updated] = await tx
      .update(jobs)
      .set({
        status: input.to,
        ...(input.to === "accepted" ? { acceptedAt: now } : {}),
        ...(input.to === "running"
          ? { startedAt: sql`coalesce(${jobs.startedAt}, ${sqlTimestamp(now)})` }
          : {}),
        ...(terminal ? { finishedAt: now, leaseExpiresAt: null } : {}),
        ...(input.to === "cancelled"
          ? {
              cancellationRequestedAt: sql`coalesce(${jobs.cancellationRequestedAt}, ${sqlTimestamp(now)})`,
              cancellationReason: reason,
              generationInterruptRequestedAt: null,
              generationInterruptReason: null,
            }
          : {}),
        ...(failureCode !== undefined ? { failureCode } : {}),
      })
      .where(ownership)
      .returning();

    if (!updated) {
      throw new HttpError(409, "JOB_UPDATE_CONFLICT", "Job changed concurrently");
    }

    const executionTransition = await updateExecutionForJob(tx, updated, input.to, {
      failureCode,
      reason,
      now,
      sourceJobStatus: job.status,
    });
    if (terminal) {
      await syncWorkerActiveJobs(tx, input.workerId);
    }

    return {
      row: updated,
      changed: true,
      executionTransition,
      retried: false,
      retryExhausted,
    };
  });

  if (result.changed) {
    if (result.retried) {
      await recordJobTransition(database, result.row, "job.failure_reported");
      await recordJobTransition(database, result.row, "job.retry_scheduled");
    } else {
      await recordJobTransition(database, result.row, JOB_TRANSITION_AUDIT_ACTIONS[input.to]);
      if (result.retryExhausted) {
        await recordJobTransition(database, result.row, "job.retry_exhausted");
      }
    }
    await recordExecutionTransition(database, result.row, result.executionTransition);
  }
  return {
    job: summarize(result.row),
    changed: result.changed,
    ...(result.retried !== undefined ? { retried: result.retried } : {}),
    ...(result.retryExhausted !== undefined ? { retryExhausted: result.retryExhausted } : {}),
  };
}

export interface RequestJobCancellationInput {
  organizationId: string;
  executionId: string;
  actorUserId: string;
  reason?: string | undefined;
  now?: Date | undefined;
}

export interface JobCancellationResult {
  job: JobSummary;
  changed: boolean;
  notifyWorker: boolean;
}

export async function requestJobCancellation(
  database: Database,
  input: RequestJobCancellationInput,
): Promise<JobCancellationResult | undefined> {
  const now = input.now ?? new Date();
  const reason = normalizeReason(input.reason);

  const result = await database.db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(
        and(eq(jobs.organizationId, input.organizationId), eq(jobs.executionId, input.executionId)),
      )
      .for("update")
      .limit(1);

    if (!job) {
      return undefined;
    }
    if (isTerminalJobStatus(job.status)) {
      return { row: job, changed: false, notifyWorker: false, executionTransition: undefined };
    }
    if (job.cancellationRequestedAt) {
      return {
        row: job,
        changed: false,
        notifyWorker: isActiveJobStatus(job.status),
        executionTransition: undefined,
      };
    }

    if (job.status === "queued") {
      const [updated] = await tx
        .update(jobs)
        .set({
          status: "cancelled",
          cancellationRequestedAt: now,
          cancellationReason: reason,
          finishedAt: now,
        })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, "queued")))
        .returning();
      if (!updated) {
        throw new HttpError(409, "JOB_CANCELLATION_CONFLICT", "Job changed concurrently");
      }
      const executionTransition = await updateExecutionForJob(tx, updated, "cancelled", {
        reason,
        now,
        sourceJobStatus: job.status,
      });
      return { row: updated, changed: true, notifyWorker: false, executionTransition };
    }

    const [updated] = await tx
      .update(jobs)
      .set({
        cancellationRequestedAt: now,
        cancellationReason: reason,
      })
      .where(
        and(
          eq(jobs.id, job.id),
          inArray(jobs.status, [...ACTIVE_JOB_STATUSES]),
          isNull(jobs.cancellationRequestedAt),
        ),
      )
      .returning();
    if (!updated) {
      throw new HttpError(409, "JOB_CANCELLATION_CONFLICT", "Job changed concurrently");
    }
    return { row: updated, changed: true, notifyWorker: true, executionTransition: undefined };
  });

  if (!result) {
    return undefined;
  }
  if (result.changed) {
    await recordJobTransition(database, result.row, "job.cancellation_requested");
    if (result.row.status === "cancelled") {
      await recordJobTransition(database, result.row, JOB_TRANSITION_AUDIT_ACTIONS.cancelled);
    }
    await recordExecutionTransition(database, result.row, result.executionTransition);
  }

  return {
    job: summarize(result.row),
    changed: result.changed,
    notifyWorker: result.notifyWorker,
  };
}

export interface RequestJobGenerationInterruptInput {
  organizationId: string;
  executionId: string;
  reason?: string | undefined;
  now?: Date | undefined;
}

export interface JobGenerationInterruptResult {
  job: JobSummary;
  changed: boolean;
  notifyWorker: boolean;
}

export async function requestJobGenerationInterrupt(
  database: Database,
  input: RequestJobGenerationInterruptInput,
): Promise<JobGenerationInterruptResult | undefined> {
  const now = input.now ?? new Date();
  const reason = normalizeReason(input.reason);

  const result = await database.db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(
        and(eq(jobs.organizationId, input.organizationId), eq(jobs.executionId, input.executionId)),
      )
      .for("update")
      .limit(1);

    if (!job) {
      return undefined;
    }
    const notifyWorker = isActiveJobStatus(job.status) && job.leaseId !== null;
    if (!notifyWorker || job.cancellationRequestedAt) {
      return { row: job, changed: false, notifyWorker: false };
    }
    if (job.generationInterruptRequestedAt) {
      return { row: job, changed: false, notifyWorker: true };
    }

    const [updated] = await tx
      .update(jobs)
      .set({
        generationInterruptRequestedAt: now,
        generationInterruptReason: reason,
      })
      .where(
        and(
          eq(jobs.id, job.id),
          isNull(jobs.generationInterruptRequestedAt),
          isNull(jobs.cancellationRequestedAt),
        ),
      )
      .returning();
    if (!updated) {
      const [latest] = await tx.select().from(jobs).where(eq(jobs.id, job.id)).limit(1);
      if (!latest) {
        return undefined;
      }
      return {
        row: latest,
        changed: false,
        notifyWorker: isActiveJobStatus(latest.status) && latest.leaseId !== null,
      };
    }
    return { row: updated, changed: true, notifyWorker: true };
  });

  if (!result) {
    return undefined;
  }
  if (result.changed) {
    await recordJobTransition(database, result.row, "job.generation_interrupt_requested");
  }
  return {
    job: summarize(result.row),
    changed: result.changed,
    notifyWorker: result.notifyWorker,
  };
}

export interface ExpireJobLeasesInput {
  now?: Date | undefined;
  limit?: number | undefined;
}

export async function expireJobLeases(
  database: Database,
  input: ExpireJobLeasesInput = {},
): Promise<ExpiredJobResult[]> {
  const now = input.now ?? new Date();
  const limit = Math.max(1, Math.min(input.limit ?? 100, 1000));

  const results = await database.db.transaction(async (tx) => {
    const expired = await tx
      .select()
      .from(jobs)
      .where(and(inArray(jobs.status, [...ACTIVE_JOB_STATUSES]), lte(jobs.leaseExpiresAt, now)))
      .orderBy(jobs.leaseExpiresAt)
      .for("update", { skipLocked: true })
      .limit(limit);

    const settled: Array<{
      row: JobRow;
      previousWorkerId: string;
      outcome: ExpiredJobResult["outcome"];
      executionTransition: ExecutionStatusChange | undefined;
    }> = [];

    for (const job of expired) {
      if (!job.workerId) {
        continue;
      }
      const previousWorkerId = job.workerId;
      let outcome: ExpiredJobResult["outcome"];

      if (job.cancellationRequestedAt) {
        outcome = "cancelled";
      } else if (job.attempt >= job.maxAttempts) {
        outcome = "failed";
      } else {
        outcome = "requeued";
      }

      const values =
        outcome === "requeued"
          ? {
              status: "queued" as const,
              workerId: null,
              leaseId: null,
              leaseExpiresAt: null,
              claimedAt: null,
              acceptedAt: null,
              startedAt: null,
              lastLeaseRenewedAt: null,
              failureCode: null,
              generationInterruptRequestedAt: null,
              generationInterruptReason: null,
            }
          : {
              status: outcome === "failed" ? ("failed" as const) : ("cancelled" as const),
              leaseExpiresAt: null,
              finishedAt: now,
              failureCode: outcome === "failed" ? ("LEASE_EXPIRED" as const) : null,
            };

      const [updated] = await tx
        .update(jobs)
        .set(values)
        .where(and(eq(jobs.id, job.id), eq(jobs.status, job.status)))
        .returning();
      if (!updated) {
        continue;
      }

      let executionTransition: ExecutionStatusChange | undefined;
      if (outcome === "requeued") {
        const recovering = await tx
          .update(executions)
          .set({ status: "recovering" })
          .where(
            and(
              eq(executions.id, job.executionId),
              eq(executions.organizationId, job.organizationId),
              inArray(executions.status, ["running", "waiting_for_tool", "waiting_for_user"]),
            ),
          )
          .returning({ id: executions.id });
        executionTransition = recovering.length > 0 ? "recovering" : undefined;
      } else {
        executionTransition = await updateExecutionForJob(tx, updated, updated.status, {
          failureCode: outcome === "failed" ? "LEASE_EXPIRED" : undefined,
          reason: job.cancellationReason,
          now,
        });
      }

      await syncWorkerActiveJobs(tx, previousWorkerId);
      settled.push({ row: updated, previousWorkerId, outcome, executionTransition });
    }

    return settled;
  });

  const expired: ExpiredJobResult[] = [];
  for (const result of results) {
    await recordJobTransition(database, result.row, "job.lease_expired");
    if (result.outcome === "requeued") {
      await recordJobTransition(database, result.row, "job.retry_scheduled");
    }
    if (result.outcome === "failed") {
      await recordJobTransition(database, result.row, "job.retry_exhausted");
      await recordJobTransition(database, result.row, JOB_TRANSITION_AUDIT_ACTIONS.failed);
    }
    if (result.outcome === "cancelled") {
      await recordJobTransition(database, result.row, JOB_TRANSITION_AUDIT_ACTIONS.cancelled);
    }
    await recordExecutionTransition(database, result.row, result.executionTransition);
    expired.push({
      job: summarize(result.row),
      previousWorkerId: result.previousWorkerId,
      outcome: result.outcome,
    });
  }

  return expired;
}

export async function listAvailableJobsForWorker(
  database: Database,
  input: { organizationId: string; workerId: string; limit?: number | undefined },
): Promise<JobSummary[]> {
  const [worker] = await database.db
    .select()
    .from(workers)
    .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
    .limit(1);
  if (!worker) {
    return [];
  }

  const limit = Math.max(1, Math.min(input.limit ?? 100, 1000));
  const rows = await database.db
    .select({ job: jobs })
    .from(jobs)
    .innerJoin(executions, eq(jobs.executionId, executions.id))
    .where(
      and(
        eq(jobs.organizationId, input.organizationId),
        eq(jobs.status, "queued"),
        isNull(jobs.cancellationRequestedAt),
        inArray(executions.status, ["queued", "analysing", "routing", "starting", "recovering"]),
        ...capabilitiesMatchSql(jobs.requiredCapabilities, worker.capabilities),
      ),
    )
    .orderBy(jobs.createdAt)
    .limit(limit);
  return rows.map((row) => summarize(row.job));
}

export async function listActiveJobsForWorker(
  database: Database,
  input: { workerId: string; organizationId: string; now?: Date | undefined },
): Promise<JobAssignment[]> {
  const now = input.now ?? new Date();
  const [worker] = await database.db
    .select({ capabilities: workers.capabilities })
    .from(workers)
    .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
    .limit(1);
  const rows = await database.db
    .select({
      job: jobs,
      task: executions.task,
      correlationId: executions.correlationId,
      agentConfiguration: agents.configuration,
      harnessSpec: executions.harnessSpec,
      executionPlan: executions.executionPlan,
    })
    .from(jobs)
    .innerJoin(executions, eq(jobs.executionId, executions.id))
    .innerJoin(agents, eq(jobs.agentId, agents.id))
    .where(
      and(
        eq(jobs.organizationId, input.organizationId),
        eq(jobs.workerId, input.workerId),
        inArray(jobs.status, [...ACTIVE_JOB_STATUSES]),
        or(isNull(jobs.leaseExpiresAt), sql`${jobs.leaseExpiresAt} > ${sqlTimestamp(now)}`),
      ),
    )
    .orderBy(jobs.claimedAt);

  return rows.map((row) => ({
    job: summarize(row.job),
    task: row.task,
    correlationId: row.correlationId,
    agentConfiguration: row.agentConfiguration,
    harnessSpec: row.harnessSpec ?? normalizeHarnessExecution(row.agentConfiguration),
    executionPlan: row.executionPlan,
    credentialInjectionAllowed: worker?.capabilities.credentialInjection === true,
  }));
}
