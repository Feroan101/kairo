import type { jobStatus } from "../db/schema.ts";
import { HttpError } from "../errors.ts";

export type JobStatus = (typeof jobStatus.enumValues)[number];

export const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["claimed", "cancelled"],
  claimed: ["accepted", "running", "failed", "cancelled"],
  accepted: ["running", "failed", "cancelled"],
  running: ["completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export const ACTIVE_JOB_STATUSES = [
  "claimed",
  "accepted",
  "running",
] as const satisfies readonly JobStatus[];

export const TERMINAL_JOB_STATUSES = [
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly JobStatus[];

export const JOB_TRANSITION_AUDIT_ACTIONS: Record<JobStatus, string> = {
  queued: "job.queued",
  claimed: "job.claimed",
  accepted: "job.accepted",
  running: "job.started",
  completed: "job.completed",
  failed: "job.failed",
  cancelled: "job.cancelled",
};

export function isActiveJobStatus(status: JobStatus): boolean {
  return ACTIVE_JOB_STATUSES.includes(status as (typeof ACTIVE_JOB_STATUSES)[number]);
}

export function isTerminalJobStatus(status: JobStatus): boolean {
  return TERMINAL_JOB_STATUSES.includes(status as (typeof TERMINAL_JOB_STATUSES)[number]);
}

export function canTransitionJobStatus(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

export function assertValidJobTransition(from: JobStatus, to: JobStatus): void {
  if (!canTransitionJobStatus(from, to)) {
    throw new HttpError(409, "INVALID_TRANSITION", `Cannot transition job from ${from} to ${to}`);
  }
}

export function isJobLeaseExpired(
  job: { leaseExpiresAt: Date | null },
  now: Date = new Date(),
): boolean {
  return job.leaseExpiresAt !== null && job.leaseExpiresAt.getTime() <= now.getTime();
}
