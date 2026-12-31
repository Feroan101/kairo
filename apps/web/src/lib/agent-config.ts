import type { Agent, ProviderConnection } from "../api/types";

export const TOOL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
export const PERMISSION_NAME_PATTERN = /^[a-z][a-z0-9_.:-]{0,127}$/;
export const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
export const PROVIDER_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;

export interface ToolPermissionEntry {
  name: string;
  allowed: boolean;
  permissions: string[];
}

export interface KnownToolDefinition {
  name: string;
  label: string;
  description: string;
  permissions: string[];
}

export const KNOWN_TOOL_CATALOG: KnownToolDefinition[] = [
  {
    name: "run_command",
    label: "Sandboxed shell (run_command)",
    description:
      "Execute commands inside the isolated workspace sandbox as an unprivileged user. Requires command.execute and an active sandbox broker on the worker.",
    permissions: ["command.execute"],
  },
];

export interface ManualSelection {
  enabled: boolean;
  agentId: string;
  provider: string;
  model: string;
  providerConnectionId: string;
}

export interface ManualSelectionOverrides {
  provider?: string | null;
  model?: string | null;
  providerConnectionId?: string | null;
}

function asConfigString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function hydrateAgentSelection(
  agent: Agent | undefined,
  connections: readonly ProviderConnection[],
  overrides: ManualSelectionOverrides = {},
): ManualSelection {
  const config = agent?.configuration ?? {};
  const overrideProvider =
    overrides.provider !== undefined ? (overrides.provider ?? "") : undefined;
  const overrideModel = overrides.model !== undefined ? (overrides.model ?? "") : undefined;
  const overrideConnectionId =
    overrides.providerConnectionId !== undefined
      ? (overrides.providerConnectionId ?? "")
      : undefined;

  const desiredConnectionId = overrideConnectionId || asConfigString(config.providerConnectionId);
  const desiredProvider = overrideProvider ?? asConfigString(config.modelProvider);

  const matchedConnection =
    (desiredConnectionId
      ? connections.find((p) => p.status === "active" && p.id === desiredConnectionId)
      : undefined) ??
    (desiredProvider
      ? connections.find((p) => p.status === "active" && p.type === desiredProvider)
      : undefined);

  return {
    enabled: true,
    agentId: agent?.id ?? "",
    provider: matchedConnection?.type ?? desiredProvider,
    model: overrideModel ?? asConfigString(config.model),
    providerConnectionId: matchedConnection?.id ?? "",
  };
}

export interface AgentParamHydrationInput {
  agentParam: string | null;
  lastAppliedParam: string | null;
  agentsPending: boolean;
  providersPending: boolean;
  agentList: readonly Agent[];
  connectionList: readonly ProviderConnection[];
}

export type AgentParamHydrationResult =
  | { apply: false; nextAppliedParam: string | null }
  | { apply: true; nextAppliedParam: string; selection: ManualSelection };

export function resolveAgentParamHydration(
  input: AgentParamHydrationInput,
): AgentParamHydrationResult {
  const { agentParam, lastAppliedParam } = input;
  if (!agentParam) return { apply: false, nextAppliedParam: null };
  if (lastAppliedParam === agentParam) {
    return { apply: false, nextAppliedParam: lastAppliedParam };
  }
  if (input.agentsPending || input.providersPending) {
    return { apply: false, nextAppliedParam: lastAppliedParam };
  }
  const agent = input.agentList.find((a) => a.id === agentParam);
  if (!agent) return { apply: false, nextAppliedParam: agentParam };
  return {
    apply: true,
    nextAppliedParam: agentParam,
    selection: hydrateAgentSelection(agent, input.connectionList),
  };
}

export function readToolPermissions(configuration: Record<string, unknown>): ToolPermissionEntry[] {
  const raw = configuration.tools;
  if (!Array.isArray(raw)) return [];
  const result: ToolPermissionEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.name !== "string" || seen.has(entry.name)) continue;
    const permissions = Array.isArray(entry.permissions)
      ? [...new Set(entry.permissions.filter((p): p is string => typeof p === "string"))]
      : [];
    seen.add(entry.name);
    result.push({
      name: entry.name,
      allowed: entry.allowed === true,
      permissions,
    });
  }
  return result;
}

export function readGrantedPermissions(configuration: Record<string, unknown>): string[] {
  const raw = configuration.grantedPermissions;
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw.filter((p): p is string => typeof p === "string" && PERMISSION_NAME_PATTERN.test(p)),
    ),
  ];
}

export function computeGrantedPermissions(
  tools: readonly ToolPermissionEntry[],
  currentGranted: readonly string[] = [],
): string[] {
  const managed = new Set<string>();
  const required = new Set<string>();
  for (const tool of tools) {
    for (const permission of tool.permissions) {
      if (!PERMISSION_NAME_PATTERN.test(permission)) continue;
      managed.add(permission);
      if (tool.allowed) required.add(permission);
    }
  }
  const preserved = currentGranted.filter(
    (permission) => PERMISSION_NAME_PATTERN.test(permission) && !managed.has(permission),
  );
  return [...new Set([...preserved, ...required])];
}

export function setToolAllowed(
  tools: readonly ToolPermissionEntry[],
  name: string,
  allowed: boolean,
  defaultPermissions: readonly string[] = [],
): ToolPermissionEntry[] {
  if (!TOOL_NAME_PATTERN.test(name)) {
    throw new Error("Tool names must start with a letter and use letters, numbers, ., _, or -.");
  }
  const exists = tools.some((tool) => tool.name === name);
  if (exists) {
    return tools.map((tool) =>
      tool.name === name ? { ...tool, allowed } : { ...tool, permissions: [...tool.permissions] },
    );
  }
  return [
    ...tools.map((tool) => ({ ...tool, permissions: [...tool.permissions] })),
    {
      name,
      allowed,
      permissions: [...new Set(defaultPermissions)],
    },
  ];
}

export function upsertToolPermission(
  tools: readonly ToolPermissionEntry[],
  input: { name: string; allowed: boolean; permissions: string[] },
): ToolPermissionEntry[] {
  const name = input.name.trim();
  if (!TOOL_NAME_PATTERN.test(name)) {
    throw new Error("Use 1–64 characters starting with a letter (letters, numbers, ., _, -).");
  }
  const permissions = [
    ...new Set(input.permissions.map((permission) => permission.trim()).filter(Boolean)),
  ];
  for (const permission of permissions) {
    if (!PERMISSION_NAME_PATTERN.test(permission)) {
      throw new Error(
        `Invalid permission "${permission}". Use lowercase names like command.execute.`,
      );
    }
  }
  if (permissions.length > 128) {
    throw new Error("A tool rule can list at most 128 permissions.");
  }
  const next: ToolPermissionEntry = { name, allowed: input.allowed, permissions };
  const index = tools.findIndex((tool) => tool.name === name);
  if (index >= 0) {
    return tools.map((tool, i) =>
      i === index ? next : { ...tool, permissions: [...tool.permissions] },
    );
  }
  if (tools.length >= 64) {
    throw new Error("An agent can configure at most 64 tool rules.");
  }
  return [...tools.map((tool) => ({ ...tool, permissions: [...tool.permissions] })), next];
}

export function removeToolPermission(
  tools: readonly ToolPermissionEntry[],
  name: string,
): ToolPermissionEntry[] {
  return tools
    .filter((tool) => tool.name !== name)
    .map((tool) => ({ ...tool, permissions: [...tool.permissions] }));
}

export function defaultNewAgentTools(): ToolPermissionEntry[] {
  return [{ name: "run_command", allowed: true, permissions: ["command.execute"] }];
}

export interface ModelCapabilities {
  streaming?: unknown;
  toolCalls?: unknown;
}

export function modelToolIssues(
  capabilities: ModelCapabilities | null | undefined,
  tools: readonly ToolPermissionEntry[],
  modelSettings: { streamResponses?: boolean } = {},
): string[] {
  if (!capabilities) return [];
  const issues: string[] = [];
  if (modelSettings.streamResponses === true && capabilities.streaming !== true) {
    issues.push(
      "Selected model does not advertise streaming support. Turn off streaming or choose another model.",
    );
  }
  if (tools.some((tool) => tool.allowed) && capabilities.toolCalls !== true) {
    issues.push(
      "Selected model does not advertise tool-call support. Disable allowed tools or choose a tool-capable model.",
    );
  }
  return issues;
}

export interface BuildAgentConfigurationOptions {
  base?: Record<string, unknown>;
  modelProvider: string;
  model: string;
  providerConnectionId?: string | null;
  tools: ToolPermissionEntry[];
  grantedPermissions?: string[];
  systemInstructions?: string;
  modelSettings?: Record<string, unknown>;
  executionPolicy?: Record<string, unknown>;
  memoryScope?: string;
}

function boundedNumber(
  value: unknown,
  min: number,
  max: number,
  integer: boolean,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (integer && !Number.isInteger(value)) return fallback;
  if (value < min || value > max) return fallback;
  return value;
}

export function buildAgentConfigurationInput(
  options: BuildAgentConfigurationOptions,
): Record<string, unknown> {
  const base = options.base ?? {};
  const modelProvider = options.modelProvider.trim();
  const model = options.model.trim();
  if (!PROVIDER_PATTERN.test(modelProvider)) {
    throw new Error("Provider must be lowercase (for example openai or anthropic).");
  }
  if (!MODEL_PATTERN.test(model)) {
    throw new Error("Enter a valid model identifier (for example gpt-4.1-mini).");
  }

  let normalizedTools: ToolPermissionEntry[] = [];
  for (const tool of options.tools) {
    normalizedTools = upsertToolPermission(normalizedTools, tool);
  }

  const baseModelSettings =
    base.modelSettings && typeof base.modelSettings === "object"
      ? (base.modelSettings as Record<string, unknown>)
      : {};
  const rawModelSettings = { ...baseModelSettings, ...(options.modelSettings ?? {}) };
  const rawStream = rawModelSettings.streamResponses;
  const modelSettings: Record<string, unknown> = {
    temperature: boundedNumber(rawModelSettings.temperature, 0, 2, false, 0.2),
    maxTokens: boundedNumber(rawModelSettings.maxTokens, 1, 100000, true, 4096),
    timeoutSeconds: boundedNumber(rawModelSettings.timeoutSeconds, 1, 300, false, 30),
    streamResponses: typeof rawStream === "boolean" ? rawStream : true,
  };

  const basePolicy =
    base.executionPolicy && typeof base.executionPolicy === "object"
      ? (base.executionPolicy as Record<string, unknown>)
      : {};
  const rawPolicy = { ...basePolicy, ...(options.executionPolicy ?? {}) };
  const executionPolicy = {
    maxIterations: boundedNumber(rawPolicy.maxIterations, 1, 100, true, 16),
    maxModelRequests: boundedNumber(rawPolicy.maxModelRequests, 1, 100, true, 16),
    maxToolCalls: boundedNumber(rawPolicy.maxToolCalls, 0, 100, true, 32),
    timeoutSeconds: boundedNumber(rawPolicy.timeoutSeconds, 1, 3600, false, 1200),
  };

  const rawHarnessVersion = base.harnessVersion;
  const harnessVersion =
    typeof rawHarnessVersion === "string" && rawHarnessVersion.trim().length > 0
      ? rawHarnessVersion.trim()
      : "0.1.0";

  const systemInstructions = options.systemInstructions ?? base.systemInstructions;
  const rawMemoryScope = options.memoryScope ?? base.memoryScope;
  const memoryScope = rawMemoryScope === "organization" ? "organization" : "private";
  const grantedSource = options.grantedPermissions ?? readGrantedPermissions(base);

  const result: Record<string, unknown> = {
    modelProvider,
    model,
    harnessVersion,
    modelSettings,
    tools: normalizedTools,
    grantedPermissions: computeGrantedPermissions(normalizedTools, grantedSource),
    executionPolicy,
    memoryScope,
  };

  const providerConnectionId = options.providerConnectionId?.trim();
  if (providerConnectionId) result.providerConnectionId = providerConnectionId;
  if (typeof systemInstructions === "string") {
    result.systemInstructions = systemInstructions.slice(0, 8000);
  }
  return result;
}
