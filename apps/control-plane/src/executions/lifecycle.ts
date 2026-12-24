import type { executionStatus } from "../db/schema.ts";
import { HttpError } from "../errors.ts";

export type ExecutionStatus = (typeof executionStatus.enumValues)[number];

export const EXECUTION_TRANSITIONS: Record<ExecutionStatus, readonly ExecutionStatus[]> = {
  queued: ["analysing", "starting", "running", "cancelling", "cancelled", "failed"],
  analysing: ["routing", "queued", "cancelling", "cancelled", "failed"],
  routing: ["queued", "starting", "running", "cancelling", "cancelled", "failed"],
  starting: ["running", "cancelling", "cancelled", "failed", "recovering"],
  running: [
    "waiting_for_tool",
    "waiting_for_user",
    "completed",
    "cancelling",
    "cancelled",
    "failed",
    "recovering",
  ],
  waiting_for_tool: ["running", "cancelling", "cancelled", "failed", "recovering"],
  waiting_for_user: ["running", "cancelling", "cancelled", "failed"],
  cancelling: ["cancelled", "failed", "recovering"],
  recovering: ["running", "cancelling", "cancelled", "failed"],
  completed: [],
  failed: [],
  cancelled: [],
};

export const ACTIVE_EXECUTION_STATUSES = [
  "queued",
  "analysing",
  "routing",
  "starting",
  "running",
  "waiting_for_tool",
  "waiting_for_user",
  "cancelling",
  "recovering",
] as const satisfies readonly ExecutionStatus[];

export const TERMINAL_EXECUTION_STATUSES = [
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly ExecutionStatus[];

export const EXECUTION_TRANSITION_AUDIT_ACTIONS: Record<ExecutionStatus, string> = {
  queued: "execution.queued",
  analysing: "execution.analysing",
  routing: "execution.routing",
  starting: "execution.starting",
  running: "execution.started",
  waiting_for_tool: "execution.waiting_for_tool",
  waiting_for_user: "execution.waiting_for_user",
  cancelling: "execution.cancelling",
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
