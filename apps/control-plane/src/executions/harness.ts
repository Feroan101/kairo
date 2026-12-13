import type { HarnessExecutionSpec } from "@kairo/contracts";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import { HttpError } from "../errors.ts";

const DEFAULT_MODEL_TIMEOUT_SECONDS = 30;
const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_MAX_MODEL_REQUESTS = 8;
const DEFAULT_MAX_TOOL_CALLS = 4;
const DEFAULT_EXECUTION_TIMEOUT_SECONDS = 120;

export function normalizeHarnessExecution(configuration: AgentConfiguration): HarnessExecutionSpec {
  if (!configuration.modelProvider || !configuration.model) {
    throw new HttpError(
      409,
      "AGENT_NOT_CONFIGURED",
      "Agent must have a model provider and model before execution",
    );
  }

  const settings = configuration.modelSettings ?? {};
  const policy = configuration.executionPolicy ?? {
    maxIterations: DEFAULT_MAX_ITERATIONS,
    maxModelRequests: DEFAULT_MAX_MODEL_REQUESTS,
    maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
    timeoutSeconds: DEFAULT_EXECUTION_TIMEOUT_SECONDS,
  };

  return {
    systemInstructions: configuration.systemInstructions ?? null,
    model: {
      provider: configuration.modelProvider,
      model: configuration.model,
      ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
      ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}),
      timeoutSeconds: settings.timeoutSeconds ?? DEFAULT_MODEL_TIMEOUT_SECONDS,
      streamResponses: settings.streamResponses ?? false,
    },
    grantedPermissions: [...new Set(configuration.grantedPermissions ?? [])],
    policy: {
      maxIterations: policy.maxIterations,
      maxModelRequests: policy.maxModelRequests,
      maxToolCalls: policy.maxToolCalls,
      timeoutSeconds: policy.timeoutSeconds,
    },
  };
}
