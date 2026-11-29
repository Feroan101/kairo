import { describe, expect, it } from "vitest";
import {
  ACTIVE_EXECUTION_STATUSES,
  assertValidExecutionTransition,
  canTransitionExecutionStatus,
  EXECUTION_TRANSITIONS,
  isTerminalExecutionStatus,
  TERMINAL_EXECUTION_STATUSES,
} from "../src/executions/lifecycle.ts";

describe("execution lifecycle", () => {
  it("allows only explicit forward transitions", () => {
    expect(canTransitionExecutionStatus("queued", "starting")).toBe(true);
    expect(canTransitionExecutionStatus("starting", "running")).toBe(true);
    expect(canTransitionExecutionStatus("running", "completed")).toBe(true);
    expect(canTransitionExecutionStatus("running", "recovering")).toBe(true);
    expect(canTransitionExecutionStatus("recovering", "running")).toBe(true);
    expect(canTransitionExecutionStatus("queued", "running")).toBe(true);
    expect(canTransitionExecutionStatus("queued", "completed")).toBe(false);
    expect(canTransitionExecutionStatus("completed", "cancelled")).toBe(false);
  });

  it("treats completed, failed, and cancelled as terminal", () => {
    expect(TERMINAL_EXECUTION_STATUSES).toEqual(["completed", "failed", "cancelled"]);
    expect(isTerminalExecutionStatus("completed")).toBe(true);
    expect(isTerminalExecutionStatus("failed")).toBe(true);
    expect(isTerminalExecutionStatus("cancelled")).toBe(true);
    expect(isTerminalExecutionStatus("recovering")).toBe(false);
    expect(EXECUTION_TRANSITIONS.completed).toEqual([]);
  });

  it("keeps every active status cancellable", () => {
    for (const status of ACTIVE_EXECUTION_STATUSES) {
      expect(canTransitionExecutionStatus(status, "cancelled")).toBe(true);
    }
  });

  it("rejects invalid transitions with a conflict error", () => {
    let thrown: unknown;
    try {
      assertValidExecutionTransition("completed", "running");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ statusCode: 409, code: "INVALID_TRANSITION" });
  });
});
