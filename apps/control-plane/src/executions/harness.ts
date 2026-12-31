import type { ExecutionPlan, HarnessExecutionSpec, HarnessModel } from "@kairo/contracts";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import { HttpError } from "../errors.ts";

const DEFAULT_MODEL_TIMEOUT_SECONDS = 30;
const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_MAX_MODEL_REQUESTS = 8;
const DEFAULT_MAX_TOOL_CALLS = 4;
const DEFAULT_EXECUTION_TIMEOUT_SECONDS = 120;
const DEFAULT_GENERATION_INTERRUPT_GRACE_SECONDS = 2;

function modelFromCandidate(
  candidate: ExecutionPlan["primary"],
  primary: HarnessModel,
): HarnessModel {
  return {
    provider: candidate.provider,
    model: candidate.model,
    ...(candidate.providerConnectionId
      ? { providerConnectionId: candidate.providerConnectionId }
      : {}),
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
  if (plan?.mode !== "automatic") {
    return spec;
  }

  const primary = modelFromCandidate(plan.primary, spec.model);
  const seen = new Set([
    `${primary.provider}:${primary.model}:${primary.providerConnectionId ?? ""}`,
  ]);
  const fallbackModels: HarnessModel[] = [];
  for (const candidate of plan.fallbacks) {
    const key = `${candidate.provider}:${candidate.model}:${candidate.providerConnectionId ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    fallbackModels.push(modelFromCandidate(candidate, primary));
  }

  return {
    ...spec,
    model: primary,
    ...(fallbackModels.length > 0 ? { fallbackModels } : {}),
  };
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
      ...(configuration.providerConnectionId
        ? { providerConnectionId: configuration.providerConnectionId }
        : {}),
      ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
      ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}),
      timeoutSeconds: settings.timeoutSeconds ?? DEFAULT_MODEL_TIMEOUT_SECONDS,
      streamResponses: settings.streamResponses ?? false,
    },
    tools: (configuration.tools ?? []).map((tool) => ({
      name: tool.name,
      allowed: tool.allowed,
      permissions: [...new Set(tool.permissions)],
    })),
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
