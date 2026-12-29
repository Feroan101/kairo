import type { ExecutionComplexity, ExecutionTaskKind } from "@kairo/contracts";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { agents, providerConnections, providerModels } from "../db/schema.ts";
import { HttpError } from "../errors.ts";
import { getOrganizationForUser } from "../identity/service.ts";
import type { ModelCapabilities } from "../providers/settings.ts";

export interface RouteTaskInput {
  organizationId: string;
  userId: string;
  task: string;
  manual?: {
    agentId?: string;
    provider?: string;
    model?: string;
    providerConnectionId?: string;
  };
}

export interface TaskAnalysis {
  kind: ExecutionTaskKind;
  complexity: ExecutionComplexity;
  requiresTools: boolean;
  estimatedContextTokens: number;
  requiredCapabilities: Array<"tools" | "streaming" | "structured_output">;
}

export interface ModelCandidate {
  provider: string;
  model: string;
  displayName: string;
  providerConnectionId: string | null;
  capabilities: ModelCapabilities;
  score: number;
  reason: string;
  incompatibilities: string[];
  warnings: string[];
}

export interface RouteTaskResult {
  mode: "automatic" | "manual";
  taskKind: ExecutionTaskKind;
  analysis: TaskAnalysis;
  agent: { id: string; name: string; status: string } | null;
  provider: string | null;
  model: string | null;
  providerConnectionId: string | null;
  primary: ModelCandidate | null;
  fallbacks: ModelCandidate[];
  reason: string;
  compatible: boolean;
  warnings: string[];
}

const TASK_SIGNALS: Record<ExecutionTaskKind, readonly string[]> = {
  research: [
    "research",
    "find",
    "compare",
    "summarize",
    "summary",
    "analyse",
    "analyze",
    "what is",
    "who is",
    "sources",
  ],
  coding: [
    "code",
    "bug",
    "implement",
    "build app",
    "refactor",
    "api",
    "test",
    "repo",
    "function",
    "file",
    "terminal",
    "debug",
  ],
  writing: ["document", "write", "draft", "email", "report", "blog", "rewrite"],
  creative: ["image", "logo", "design", "illustrat", "poster"],
  general: [],
};

const AGENT_SIGNALS: Record<ExecutionTaskKind, readonly string[]> = {
  research: ["research", "analyst", "search", "investigator"],
  coding: ["code", "coding", "engineer", "developer", "software"],
  writing: ["write", "writer", "content", "document"],
  creative: ["creative", "design", "image"],
  general: ["general", "assistant"],
};

export const STARTER_AGENT_DESCRIPTION = "Automatically created by Kairo for task-only executions.";
export const STARTER_AGENT_MODEL = "kairo-managed";

export function analyzeTask(task: string): TaskAnalysis {
  const normalized = task.trim().toLowerCase();
  const words = normalized.split(/\s+/).filter(Boolean);
  let kind: ExecutionTaskKind = "general";
  let strongestSignal = 0;

  for (const [candidateKind, signals] of Object.entries(TASK_SIGNALS) as Array<
    [ExecutionTaskKind, readonly string[]]
  >) {
    const matches = signals.filter((signal) => normalized.includes(signal)).length;
    if (matches > strongestSignal) {
      strongestSignal = matches;
      kind = candidateKind;
    }
  }

  const requiresTools =
    kind === "coding" ||
    /\b(file|files|repo|repository|terminal|shell|git|command|run|test|debug|edit|write to|update)\b/.test(
      normalized,
    );
  const estimatedContextTokens = Math.min(1_000_000, Math.max(1, Math.ceil(task.length / 3)));
  const complexity: ExecutionComplexity =
    estimatedContextTokens > 6000 || words.length > 900
      ? "complex"
      : estimatedContextTokens > 1200 || words.length > 180
        ? "moderate"
        : "simple";
  const requiredCapabilities: TaskAnalysis["requiredCapabilities"] = [];
  if (requiresTools) {
    requiredCapabilities.push("tools");
  }
  if (complexity !== "simple" || kind === "coding") {
    requiredCapabilities.push("streaming");
  }
  if (kind === "research" || normalized.includes("json") || normalized.includes("structured")) {
    requiredCapabilities.push("structured_output");
  }

  return {
    kind,
    complexity,
    requiresTools,
    estimatedContextTokens,
    requiredCapabilities,
  };
}

export function scoreModelCandidate(
  candidate: Omit<ModelCandidate, "score" | "reason" | "incompatibilities" | "warnings">,
  analysis: TaskAnalysis,
  connectionStatus: "active" | "disabled",
  validationStatus: "unknown" | "valid" | "invalid",
): ModelCandidate {
  const incompatibilities: string[] = [];
  const reasons: string[] = [];
  let score = 0;

  if (connectionStatus === "active") {
    score += 6;
    reasons.push("active provider connection");
  } else {
    score -= 20;
    incompatibilities.push("Provider connection is disabled.");
  }
  if (validationStatus === "valid") {
    score += 5;
    reasons.push("validated provider connection");
  } else if (validationStatus === "invalid") {
    score -= 10;
    incompatibilities.push("Provider connection validation failed.");
  }

  const capabilities = candidate.capabilities;
  if (analysis.requiredCapabilities.includes("tools")) {
    if (capabilities.toolCalls) {
      score += 15;
      reasons.push("supports tool calls");
    } else {
      score -= 25;
      incompatibilities.push("Model does not support tool calls required by this task.");
    }
  }
  if (analysis.requiredCapabilities.includes("streaming")) {
    if (capabilities.streaming) {
      score += 5;
      reasons.push("supports streaming");
    } else {
      score -= 8;
      incompatibilities.push("Model does not support streaming for this task.");
    }
  }
  if (analysis.requiredCapabilities.includes("structured_output")) {
    if (capabilities.structuredOutput) {
      score += 6;
      reasons.push("supports structured output");
    } else {
      score -= 4;
      incompatibilities.push("Model does not advertise structured output support.");
    }
  }
  if (analysis.complexity === "complex" && capabilities.toolCalls) {
    score += 3;
  }

  return {
    ...candidate,
    score,
    reason: reasons.length ? reasons.join(", ") : "available model",
    incompatibilities,
    warnings: [...incompatibilities],
  };
}

function scoreAgent(name: string, description: string | null, kind: ExecutionTaskKind): number {
  const haystack = `${name} ${description ?? ""}`.toLowerCase();
  return AGENT_SIGNALS[kind].reduce(
    (score, signal) => score + (haystack.includes(signal) ? 3 : 0),
    0,
  );
}

function uniqueModels(candidates: ModelCandidate[]): ModelCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.provider}:${candidate.model}:${candidate.providerConnectionId ?? ""}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export async function resolveTaskRoute(
  db: Database,
  input: RouteTaskInput,
): Promise<RouteTaskResult> {
  const membership = await getOrganizationForUser(db, input.userId, input.organizationId);
  if (!membership) {
    throw new HttpError(404, "NOT_FOUND", "Organization not found");
  }
  const task = input.task.trim();
  if (!task) {
    throw new HttpError(400, "VALIDATION_ERROR", "Task is required");
  }

  const analysis = analyzeTask(task);
  const warnings: string[] = [];
  const allAgents = await db.db
    .select()
    .from(agents)
    .where(eq(agents.organizationId, input.organizationId));
  const activeAgents = allAgents.filter((agent) => agent.status === "active");

  let agent = null as (typeof allAgents)[number] | null;
  if (input.manual?.agentId) {
    agent = allAgents.find((candidate) => candidate.id === input.manual?.agentId) ?? null;
    if (!agent) {
      throw new HttpError(404, "NOT_FOUND", "Selected agent not found");
    }
  } else {
    const selectableAgents = activeAgents.filter(
      (candidate) => candidate.description !== STARTER_AGENT_DESCRIPTION,
    );
    agent =
      [...selectableAgents].sort(
        (left, right) =>
          scoreAgent(right.name, right.description, analysis.kind) -
            scoreAgent(left.name, left.description, analysis.kind) ||
          left.createdAt.getTime() - right.createdAt.getTime(),
      )[0] ?? null;
  }

  const modelRows = await db.db
    .select({
      connection: providerConnections,
      model: providerModels,
    })
    .from(providerModels)
    .innerJoin(providerConnections, eq(providerModels.providerConnectionId, providerConnections.id))
    .where(
      and(
        eq(providerModels.organizationId, input.organizationId),
        eq(providerConnections.organizationId, input.organizationId),
        eq(providerModels.available, true),
      ),
    );

  const candidates = uniqueModels(
    modelRows.map(({ connection, model }) =>
      scoreModelCandidate(
        {
          provider: connection.type,
          model: model.modelId,
          displayName: model.displayName,
          providerConnectionId: connection.id,
          capabilities: model.capabilities,
        },
        analysis,
        connection.status,
        connection.validationStatus,
      ),
    ),
  );

  const manualProvider = input.manual?.provider?.trim() || null;
  const manualModel = input.manual?.model?.trim() || null;
  const manualConnectionId = input.manual?.providerConnectionId?.trim() || null;

  const availableRanked = candidates
    .filter((candidate) => candidate.providerConnectionId !== null)
    .sort((left, right) => right.score - left.score || left.model.localeCompare(right.model));
  let ranked = availableRanked.filter((candidate) => candidate.incompatibilities.length === 0);

  const manualSelection = Boolean(manualConnectionId || manualProvider || manualModel);
  if (manualSelection) {
    const manualCandidates = availableRanked.filter((candidate) => {
      if (manualConnectionId && candidate.providerConnectionId !== manualConnectionId) {
        return false;
      }
      if (manualProvider && candidate.provider !== manualProvider) {
        return false;
      }
      if (manualModel && candidate.model !== manualModel) {
        return false;
      }
      return true;
    });
    if (manualCandidates.length === 0) {
      const reason = "Manual model selection is not available in the provider registry.";
      return {
        mode: "manual",
        taskKind: analysis.kind,
        analysis,
        agent: agent ? { id: agent.id, name: agent.name, status: agent.status } : null,
        provider: manualProvider,
        model: manualModel,
        providerConnectionId: manualConnectionId,
        primary: null,
        fallbacks: [],
        reason,
        compatible: false,
        warnings: [reason, ...warnings],
      };
    }
    const compatibleManual = manualCandidates.filter(
      (candidate) => candidate.incompatibilities.length === 0,
    );
    if (compatibleManual.length === 0) {
      const details = manualCandidates
        .flatMap((candidate) => candidate.incompatibilities)
        .filter((detail, index, all) => all.indexOf(detail) === index);
      const reason = details.length
        ? `Manual model selection is not available: ${details.join(" ")}`
        : "Manual model selection is not available in the provider registry.";
      return {
        mode: "manual",
        taskKind: analysis.kind,
        analysis,
        agent: agent ? { id: agent.id, name: agent.name, status: agent.status } : null,
        provider: manualProvider,
        model: manualModel,
        providerConnectionId: manualConnectionId,
        primary: null,
        fallbacks: [],
        reason,
        compatible: false,
        warnings: [reason, ...warnings],
      };
    }
    ranked = compatibleManual;
  } else if (agent) {
    const configured = agent.configuration ?? {};
    const configuredProvider = configured.modelProvider ?? null;
    const configuredModel = configured.model ?? null;
    const configuredConnectionId = configured.providerConnectionId ?? null;
    if (configuredModel !== STARTER_AGENT_MODEL) {
      const matching = ranked.filter(
        (candidate) =>
          (!configuredProvider || candidate.provider === configuredProvider) &&
          (!configuredModel || candidate.model === configuredModel) &&
          (!configuredConnectionId || candidate.providerConnectionId === configuredConnectionId),
      );
      if (matching.length > 0) {
        const primaryMatch = matching[0];
        const alternates = ranked.filter(
          (candidate) =>
            !(
              candidate.provider === primaryMatch?.provider &&
              candidate.model === primaryMatch?.model &&
              candidate.providerConnectionId === primaryMatch?.providerConnectionId
            ),
        );
        ranked = [...matching, ...alternates];
      } else if (configuredModel || configuredProvider) {
        warnings.push("Agent model is unavailable; Kairo selected an available model instead.");
      }
    }
  }

  let primary = ranked[0] ?? null;
  if (!primary && agent && agent.description !== STARTER_AGENT_DESCRIPTION) {
    const configured = agent.configuration ?? {};
    const configuredModel = configured.model ?? null;
    const configuredConnectionId = configured.providerConnectionId ?? null;
    const discoveredConfigured = candidates.some(
      (candidate) =>
        candidate.provider === configured.modelProvider &&
        candidate.model === configuredModel &&
        (configuredConnectionId === null ||
          candidate.providerConnectionId === configuredConnectionId),
    );
    if (
      configured.modelProvider &&
      configuredModel &&
      configuredModel !== STARTER_AGENT_MODEL &&
      !discoveredConfigured
    ) {
      const connection = configuredConnectionId
        ? (
            await db.db
              .select({
                status: providerConnections.status,
                validationStatus: providerConnections.validationStatus,
              })
              .from(providerConnections)
              .where(
                and(
                  eq(providerConnections.id, configuredConnectionId),
                  eq(providerConnections.organizationId, input.organizationId),
                ),
              )
              .limit(1)
          )[0]
        : undefined;
      const usableConnection = configuredConnectionId
        ? connection?.status === "active" && connection.validationStatus !== "invalid"
        : true;
      if (usableConnection) {
        primary = scoreModelCandidate(
          {
            provider: configured.modelProvider,
            model: configuredModel,
            displayName: configuredModel,
            providerConnectionId: configuredConnectionId,
            capabilities: {
              streaming: configured.modelSettings?.streamResponses !== false,
              toolCalls: true,
              structuredOutput: false,
            },
          },
          analysis,
          connection?.status ?? "active",
          connection?.validationStatus ?? "unknown",
        );
        warnings.push(
          "Using the agent's configured model because provider discovery is unavailable.",
        );
      }
    }
  }

  warnings.push(...(primary?.warnings ?? []));
  warnings.push(
    "Provider registry does not expose cost or latency metadata; selection uses capability and connection health signals.",
  );

  const manualModelSelection = Boolean(manualProvider || manualModel || manualConnectionId);
  const reason =
    manualModelSelection && primary
      ? "Using your manual selection for this task."
      : primary
        ? `Selected ${primary.model} from ${primary.provider} for ${analysis.kind} work (${primary.reason}).`
        : "No available execution model found.";

  return {
    mode: manualModelSelection ? "manual" : "automatic",
    taskKind: analysis.kind,
    analysis,
    agent: agent ? { id: agent.id, name: agent.name, status: agent.status } : null,
    provider: primary?.provider ?? null,
    model: primary?.model ?? null,
    providerConnectionId: primary?.providerConnectionId ?? null,
    primary,
    fallbacks: manualModelSelection ? [] : ranked.slice(1, 5),
    reason,
    compatible: primary ? primary.incompatibilities.length === 0 : false,
    warnings,
  };
}
