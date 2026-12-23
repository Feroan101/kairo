import type {
  ExecutionPlan,
  HarnessExecutionSpec,
  HarnessModel,
} from "@kairo/contracts";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import { HttpError } from "../errors.ts";

const DEFAULT_MODEL_TIMEOUT_SECONDS = 30;
const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_MAX_MODEL_REQUESTS = 8;
const DEFAULT_MAX_TOOL_CALLS = 4;
const DEFAULT_EXECUTION_TIMEOUT_SECONDS = 120;
const DEFAULT_GENERATION_INTERRUPT_GRACE_SECONDS = 2;

function modelFromPrimary(
  provider: string,
  model: string,
  primary: HarnessModel,
): HarnessModel {
  return {
    provider,
    model,
    ...(primary.temperature !== undefined ? { temperature: primary.temperature } : {}),
    ...(primary.maxTokens !== undefined ? { maxTokens: primary.maxTokens } : {}),
    timeoutSeconds: primary.timeoutSeconds,
    streamResponses: primary.streamResponses,
  };
}

export function applyExecutionPlanToHarnessSpec(
  spec: HarnessExecutionSpec,
  plan: ExecutionPlan | null | undefined,
): HarnessExecutionSpec {
  if (!plan || plan.mode !== "automatic" || plan.fallbacks.length === 0) {
    return spec;
  }

  const seen = new Set([`${spec.model.provider}:${spec.model.model}`]);
  const fallbackModels: HarnessModel[] = [];
  for (const candidate of plan.fallbacks) {
    const key = `${candidate.provider}:${candidate.model}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    fallbackModels.push(modelFromPrimary(candidate.provider, candidate.model, spec.model));
  }

  if (fallbackModels.length === 0) {
    return spec;
  }
  return { ...spec, fallbackModels };
}

export function normalizeHarnessExecution(
  configuration: AgentConfiguration,
  plan?: ExecutionPlan | null,
): HarnessExecutionSpec {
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

  const spec: HarnessExecutionSpec = {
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
      generationInterruptGraceSeconds: DEFAULT_GENERATION_INTERRUPT_GRACE_SECONDS,
    },
  };

  return applyExecutionPlanToHarnessSpec(spec, plan);
}
