import { EXECUTION_PLAN_SCHEMA_VERSION, type ExecutionPlan } from "@kairo/contracts";
import { describe, expect, it } from "vitest";
import { applyExecutionPlanToHarnessSpec } from "../src/executions/harness.ts";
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
    expect(canTransitionExecutionStatus("queued", "analysing")).toBe(true);
    expect(canTransitionExecutionStatus("analysing", "routing")).toBe(true);
    expect(canTransitionExecutionStatus("routing", "queued")).toBe(true);
    expect(canTransitionExecutionStatus("running", "waiting_for_tool")).toBe(true);
    expect(canTransitionExecutionStatus("waiting_for_tool", "running")).toBe(true);
    expect(canTransitionExecutionStatus("running", "waiting_for_user")).toBe(true);
    expect(canTransitionExecutionStatus("running", "cancelling")).toBe(true);
    expect(canTransitionExecutionStatus("cancelling", "cancelled")).toBe(true);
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

  it("adds deduplicated automatic fallbacks and respects manual model selection", () => {
    const spec = {
      systemInstructions: null,
      model: {
        provider: "openai",
        model: "primary",
        temperature: 0.2,
        maxTokens: 4096,
        timeoutSeconds: 30,
        streamResponses: true,
      },
      grantedPermissions: [],
      policy: {
        maxIterations: 8,
        maxModelRequests: 8,
        maxToolCalls: 0,
        timeoutSeconds: 120,
        generationInterruptGraceSeconds: 2,
      },
    };
    const selection = (provider: string, model: string) => ({
      provider,
      model,
      providerConnectionId: null,
      score: 0,
      reason: "test",
    });
    const plan: ExecutionPlan = {
      schemaVersion: EXECUTION_PLAN_SCHEMA_VERSION,
      mode: "automatic",
      taskKind: "general",
      complexity: "simple",
      requiresTools: false,
      estimatedContextTokens: 1,
      selectedAgentId: null,
      primary: selection("openai", "primary"),
      fallbacks: [
        selection("openai", "primary"),
        selection("anthropic", "fallback"),
        selection("anthropic", "fallback"),
      ],
      reason: "test",
      warnings: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const automatic = applyExecutionPlanToHarnessSpec(spec, plan);
    expect(automatic.fallbackModels).toEqual([
      {
        provider: "anthropic",
        model: "fallback",
        temperature: 0.2,
        maxTokens: 4096,
        timeoutSeconds: 30,
        streamResponses: true,
      },
    ]);

    expect(
      applyExecutionPlanToHarnessSpec(spec, { ...plan, mode: "manual" }).fallbackModels,
    ).toBeUndefined();
  });
});
