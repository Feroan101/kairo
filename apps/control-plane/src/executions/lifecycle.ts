import type { executionStatus } from "../db/schema.ts";
import { HttpError } from "../errors.ts";

export type ExecutionStatus = (typeof executionStatus.enumValues)[number];

export const EXECUTION_TRANSITIONS: Record<ExecutionStatus, readonly ExecutionStatus[]> = {
  queued: ["starting", "running", "failed", "cancelled"],
  starting: ["running", "failed", "cancelled"],
  running: ["completed", "failed", "cancelled", "recovering"],
  recovering: ["running", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export const ACTIVE_EXECUTION_STATUSES = [
  "queued",
  "starting",
  "running",
  "recovering",
] as const satisfies readonly ExecutionStatus[];

export const TERMINAL_EXECUTION_STATUSES = [
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly ExecutionStatus[];

export const EXECUTION_TRANSITION_AUDIT_ACTIONS: Record<ExecutionStatus, string> = {
  queued: "execution.queued",
  starting: "execution.starting",
  running: "execution.started",
  recovering: "execution.recovering",
  completed: "execution.completed",
  failed: "execution.failed",
  cancelled: "execution.cancelled",
};

export function isTerminalExecutionStatus(status: ExecutionStatus): boolean {
  return TERMINAL_EXECUTION_STATUSES.includes(
    status as (typeof TERMINAL_EXECUTION_STATUSES)[number],
  );
}

export function canTransitionExecutionStatus(from: ExecutionStatus, to: ExecutionStatus): boolean {
  return EXECUTION_TRANSITIONS[from].includes(to);
}

export function assertValidExecutionTransition(from: ExecutionStatus, to: ExecutionStatus): void {
  if (!canTransitionExecutionStatus(from, to)) {
    throw new HttpError(
      409,
      "INVALID_TRANSITION",
      `Cannot transition execution from ${from} to ${to}`,
    );
  }
}
