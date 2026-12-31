import type {
  Agent,
  Execution,
  ExecutionEvent,
  ExecutionPlan,
  Job,
  JobStatus,
  Organization,
  ProviderConnection,
  ProviderDiscoveryResult,
  ProviderModel,
  ProviderValidationResult,
  TaskRouteCandidate,
  TaskRouteResult,
  User,
  Worker,
} from "./types";

export const DEMO_ORG_ID = "11111111-4111-4111-8111-111111111111";
export const DEMO_USER: User = {
  id: "11111111-4111-4111-8111-111111111112",
  email: "demo@kairo.local",
  displayName: "Demo User",
  createdAt: "2026-01-01T00:00:00.000Z",
};

export function isDemoMode(): boolean {
  return import.meta.env.VITE_DEMO_MODE !== "false";
}

const OPENAI_CONNECTION_ID = "44444444-4444-4444-8444-444444444441";
const ANTHROPIC_CONNECTION_ID = "44444444-4444-4444-8444-444444444442";
const GEMINI_CONNECTION_ID = "44444444-4444-4444-8444-444444444443";
const OLLAMA_CONNECTION_ID = "44444444-4444-4444-8444-444444444444";
const CODING_AGENT_ID = "22222222-2222-4222-8222-222222222221";
const RESEARCH_AGENT_ID = "22222222-2222-4222-8222-222222222222";
const WRITER_AGENT_ID = "22222222-2222-4222-8222-222222222223";
const COMPLETED_EXECUTION_ID = "33333333-3333-4333-8333-333333333331";
const RUNNING_EXECUTION_ID = "33333333-3333-4333-8333-333333333332";
const FAILED_EXECUTION_ID = "33333333-3333-4333-8333-333333333333";

const RESEARCH_TASK =
  "Research the tradeoffs between Postgres row-level security and application-layer tenancy";
const RUNNING_TASK = "Add a dark mode toggle to the settings screen and verify the build";
const FAILED_TASK = "Generate the Q3 launch narrative from the attached notes";

const SIGNED_OUT_KEY = "kairo.demo.signedOut";

export function shouldAutoEnterDemo(): boolean {
  return isDemoMode() && localStorage.getItem(SIGNED_OUT_KEY) !== "true";
}

export function markDemoSignedOut(): void {
  localStorage.setItem(SIGNED_OUT_KEY, "true");
}

export function clearDemoSignedOut(): void {
  localStorage.removeItem(SIGNED_OUT_KEY);
}

type DemoState = {
  organizations: Organization[];
  agents: Agent[];
  executions: Execution[];
  events: Record<string, ExecutionEvent[]>;
  providers: ProviderConnection[];
  models: ProviderModel[];
  workers: Worker[];
};

const STORAGE_KEY = "kairo.demo.state.v1";

class ApiError extends Error {
  code: string;
  status: number;
  constructor(error: { code: string; message: string }, status: number) {
    super(error.message);
    this.code = error.code;
    this.status = status;
  }
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function minutesAhead(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  occurredAt: string,
  component = "harness",
): ExecutionEvent {
  return {
    eventId: crypto.randomUUID(),
    type,
    schemaVersion: "1.0.0",
    occurredAt,
    correlationId: null,
    causationId: null,
    source: { component, instanceId: "demo-worker-1" },
    payload,
    receivedAt: occurredAt,
  };
}

function seed(): DemoState {
  const org: Organization = {
    id: DEMO_ORG_ID,
    name: "Kairo Demo",
    role: "owner",
    createdAt: minutesAgo(60 * 24 * 14),
  };

  const agents: Agent[] = [
    {
      id: CODING_AGENT_ID,
      organizationId: DEMO_ORG_ID,
      createdByUserId: DEMO_USER.id,
      name: "Coding Agent",
      description: "Inspects repositories, edits files, runs checks, and reports verified changes.",
      status: "active",
      configuration: {
        modelProvider: "anthropic",
        model: "claude-sonnet-4-5",
        providerConnectionId: ANTHROPIC_CONNECTION_ID,
        harnessVersion: "0.1.0",
        systemInstructions: "Work only inside the provided workspace. Verify changes with tests.",
        capabilities: ["tool-calls", "coding", "long-context"],
        modelSettings: { temperature: 0.2, maxTokens: 8192, streamResponses: true },
        tools: [{ name: "run_command", allowed: true, permissions: ["command.execute"] }],
        grantedPermissions: ["command.execute"],
        executionPolicy: {
          maxIterations: 24,
          maxModelRequests: 24,
          maxToolCalls: 64,
          timeoutSeconds: 1800,
        },
        memoryScope: "project",
      },
      createdAt: minutesAgo(60 * 24 * 12),
      updatedAt: minutesAgo(60 * 5),
    },
    {
      id: RESEARCH_AGENT_ID,
      organizationId: DEMO_ORG_ID,
      createdByUserId: DEMO_USER.id,
      name: "Research Analyst",
      description: "Gathers sources, compares options, and produces concise research briefs.",
      status: "active",
      configuration: {
        modelProvider: "openai",
        model: "gpt-4.1-mini",
        providerConnectionId: OPENAI_CONNECTION_ID,
        harnessVersion: "0.1.0",
        systemInstructions: "Prefer primary sources and state uncertainty explicitly.",
        capabilities: ["research", "web", "citations"],
        modelSettings: { temperature: 0.3, maxTokens: 4096, streamResponses: true },
        executionPolicy: {
          maxIterations: 12,
          maxModelRequests: 12,
          maxToolCalls: 24,
          timeoutSeconds: 900,
        },
        memoryScope: "private",
      },
      createdAt: minutesAgo(60 * 24 * 10),
      updatedAt: minutesAgo(60 * 30),
    },
    {
      id: WRITER_AGENT_ID,
      organizationId: DEMO_ORG_ID,
      createdByUserId: DEMO_USER.id,
      name: "Draft Writer",
      description: "Writes structured documents and marketing copy with a clear editorial voice.",
      status: "paused",
      configuration: {
        modelProvider: "gemini",
        model: "gemini-2.5-flash",
        harnessVersion: "0.1.0",
        systemInstructions: "Write clearly. Avoid unsupported claims.",
        capabilities: ["writing", "long-context"],
        modelSettings: { temperature: 0.5, maxTokens: 4096, streamResponses: true },
        executionPolicy: {
          maxIterations: 8,
          maxModelRequests: 8,
          maxToolCalls: 8,
          timeoutSeconds: 600,
        },
        memoryScope: "private",
      },
      createdAt: minutesAgo(60 * 24 * 8),
      updatedAt: minutesAgo(60 * 60 * 3),
    },
  ];

  const providers: ProviderConnection[] = [
    {
      id: OPENAI_CONNECTION_ID,
      organizationId: DEMO_ORG_ID,
      type: "openai",
      name: "OpenAI",
      status: "active",
      baseUrlConfigured: false,
      hasCredential: true,
      settings: {},
      validationStatus: "valid",
      validationCode: null,
      discoveredModelCount: 2,
      lastValidatedAt: minutesAgo(60 * 2),
      credentialUpdatedAt: minutesAgo(60 * 24 * 3),
      createdAt: minutesAgo(60 * 24 * 10),
      updatedAt: minutesAgo(60 * 2),
    },
    {
      id: ANTHROPIC_CONNECTION_ID,
      organizationId: DEMO_ORG_ID,
      type: "anthropic",
      name: "Anthropic",
      status: "active",
      baseUrlConfigured: false,
      hasCredential: true,
      settings: {},
      validationStatus: "valid",
      validationCode: null,
      discoveredModelCount: 2,
      lastValidatedAt: minutesAgo(60 * 4),
      credentialUpdatedAt: minutesAgo(60 * 24 * 5),
      createdAt: minutesAgo(60 * 24 * 12),
      updatedAt: minutesAgo(60 * 4),
    },
    {
      id: GEMINI_CONNECTION_ID,
      organizationId: DEMO_ORG_ID,
      type: "gemini",
      name: "Google Gemini",
      status: "active",
      baseUrlConfigured: false,
      hasCredential: true,
      settings: {},
      validationStatus: "valid",
      validationCode: null,
      discoveredModelCount: 1,
      lastValidatedAt: minutesAgo(60 * 8),
      credentialUpdatedAt: minutesAgo(60 * 24 * 4),
      createdAt: minutesAgo(60 * 24 * 8),
      updatedAt: minutesAgo(60 * 8),
    },
    {
      id: OLLAMA_CONNECTION_ID,
      organizationId: DEMO_ORG_ID,
      type: "ollama",
      name: "Local Ollama",
      status: "active",
      baseUrlConfigured: true,
      hasCredential: false,
      settings: { baseUrl: "http://127.0.0.1:11434" },
      validationStatus: "valid",
      validationCode: null,
      discoveredModelCount: 1,
      lastValidatedAt: minutesAgo(60 * 12),
      credentialUpdatedAt: null,
      createdAt: minutesAgo(60 * 24 * 6),
      updatedAt: minutesAgo(60 * 12),
    },
  ];

  const models: ProviderModel[] = [
    {
      id: "55555555-5555-4555-8555-555555555541",
      providerConnectionId: OPENAI_CONNECTION_ID,
      modelId: "gpt-4.1-mini",
      displayName: "GPT-4.1 mini",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      available: true,
      discoveredAt: minutesAgo(60 * 24 * 10),
      lastSeenAt: minutesAgo(60 * 2),
    },
    {
      id: "55555555-5555-4555-8555-555555555542",
      providerConnectionId: OPENAI_CONNECTION_ID,
      modelId: "gpt-4.1",
      displayName: "GPT-4.1",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      available: true,
      discoveredAt: minutesAgo(60 * 24 * 10),
      lastSeenAt: minutesAgo(60 * 2),
    },
    {
      id: "55555555-5555-4555-8555-555555555543",
      providerConnectionId: ANTHROPIC_CONNECTION_ID,
      modelId: "claude-sonnet-4-5",
      displayName: "Claude Sonnet 4.5",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      available: true,
      discoveredAt: minutesAgo(60 * 24 * 12),
      lastSeenAt: minutesAgo(60 * 4),
    },
    {
      id: "55555555-5555-4555-8555-555555555544",
      providerConnectionId: ANTHROPIC_CONNECTION_ID,
      modelId: "claude-haiku-4-5",
      displayName: "Claude Haiku 4.5",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: false },
      available: false,
      discoveredAt: minutesAgo(60 * 24 * 12),
      lastSeenAt: minutesAgo(60 * 24),
    },
    {
      id: "55555555-5555-4555-8555-555555555545",
      providerConnectionId: GEMINI_CONNECTION_ID,
      modelId: "gemini-2.5-flash",
      displayName: "Gemini 2.5 Flash",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      available: true,
      discoveredAt: minutesAgo(60 * 24 * 8),
      lastSeenAt: minutesAgo(60 * 8),
    },
    {
      id: "55555555-5555-4555-8555-555555555546",
      providerConnectionId: OLLAMA_CONNECTION_ID,
      modelId: "qwen2.5-coder:7b",
      displayName: "Qwen2.5 Coder 7B",
      capabilities: { streaming: true, toolCalls: false, structuredOutput: false },
      available: true,
      discoveredAt: minutesAgo(60 * 24 * 6),
      lastSeenAt: minutesAgo(60 * 12),
    },
  ];

  const executions: Execution[] = [
    {
      id: COMPLETED_EXECUTION_ID,
      organizationId: DEMO_ORG_ID,
      agentId: RESEARCH_AGENT_ID,
      requestedByUserId: DEMO_USER.id,
      status: "completed",
      task: RESEARCH_TASK,
      correlationId: null,
      startedAt: minutesAgo(95),
      finishedAt: minutesAgo(90),
      cancellationRequestedAt: null,
      cancellationReason: null,
      failureCode: null,
      createdAt: minutesAgo(96),
      updatedAt: minutesAgo(90),
    },
    {
      id: RUNNING_EXECUTION_ID,
      organizationId: DEMO_ORG_ID,
      agentId: CODING_AGENT_ID,
      requestedByUserId: DEMO_USER.id,
      status: "running",
      task: RUNNING_TASK,
      correlationId: null,
      startedAt: minutesAgo(2),
      finishedAt: null,
      cancellationRequestedAt: null,
      cancellationReason: null,
      failureCode: null,
      createdAt: minutesAgo(3),
      updatedAt: minutesAgo(1),
    },
    {
      id: FAILED_EXECUTION_ID,
      organizationId: DEMO_ORG_ID,
      agentId: WRITER_AGENT_ID,
      requestedByUserId: DEMO_USER.id,
      status: "failed",
      task: FAILED_TASK,
      correlationId: null,
      startedAt: minutesAgo(60 * 20),
      finishedAt: minutesAgo(60 * 20 - 4),
      cancellationRequestedAt: null,
      cancellationReason: null,
      failureCode: "provider_rate_limited",
      createdAt: minutesAgo(60 * 20),
      updatedAt: minutesAgo(60 * 20 - 4),
    },
  ];

  const events: Record<string, ExecutionEvent[]> = {
    [COMPLETED_EXECUTION_ID]: [
      makeEvent(
        "execution.created",
        { task: RESEARCH_TASK, agentId: RESEARCH_AGENT_ID },
        minutesAgo(96),
        "control-plane",
      ),
      makeEvent(
        "agent.started",
        { agentId: RESEARCH_AGENT_ID, harnessVersion: "0.1.0" },
        minutesAgo(95),
      ),
      makeEvent(
        "model.requested",
        { provider: "openai", model: "gpt-4.1-mini", requestId: "demo-completed-req-1" },
        minutesAgo(95),
      ),
      makeEvent(
        "model.responded",
        {
          requestId: "demo-completed-req-1",
          decisionType: "tool_calls",
          finishReason: "tool_calls",
          toolNames: ["web_search"],
          usage: { input_tokens: 1840, output_tokens: 220 },
        },
        minutesAgo(95),
      ),
      makeEvent(
        "tool.started",
        {
          toolCallId: "demo-completed-tool-1",
          toolName: "web_search",
          arguments: { query: "Postgres row level security multi tenant tradeoffs" },
        },
        minutesAgo(94),
      ),
      makeEvent(
        "tool.completed",
        {
          toolCallId: "demo-completed-tool-1",
          toolName: "web_search",
          durationMs: 1240,
          output: "6 relevant results on PostgreSQL row-level security trade-offs.",
        },
        minutesAgo(94),
      ),
      makeEvent(
        "model.responded",
        {
          requestId: "demo-completed-req-2",
          decisionType: "final",
          finishReason: "stop",
          toolNames: [],
          usage: { input_tokens: 4280, output_tokens: 720 },
        },
        minutesAgo(91),
      ),
      makeEvent(
        "execution.completed",
        {
          output:
            "Row-level security is a good fit when tenants share a Postgres cluster and queries can be consistently scoped through a request context. Application-layer tenancy is simpler to implement but requires strict discipline in every query path. For Kairo, use RLS as the database boundary and keep application checks as defence in depth.",
          iterations: 3,
          modelRequests: 2,
          toolCalls: 1,
          usage: { input_tokens: 6120, output_tokens: 940 },
          checkpointCount: 0,
          lastCheckpointId: null,
        },
        minutesAgo(90),
      ),
    ],
    [RUNNING_EXECUTION_ID]: [
      makeEvent(
        "execution.created",
        { task: RUNNING_TASK, agentId: CODING_AGENT_ID },
        minutesAgo(3),
        "control-plane",
      ),
      makeEvent(
        "agent.started",
        { agentId: CODING_AGENT_ID, harnessVersion: "0.1.0" },
        minutesAgo(2),
      ),
      makeEvent(
        "model.requested",
        { provider: "anthropic", model: "claude-sonnet-4-5", requestId: "demo-running-req-1" },
        minutesAgo(2),
      ),
      makeEvent(
        "model.responded",
        {
          requestId: "demo-running-req-1",
          decisionType: "tool_calls",
          finishReason: "tool_calls",
          toolNames: ["file_edit"],
          usage: { input_tokens: 2210, output_tokens: 315 },
        },
        minutesAgo(2),
      ),
      makeEvent(
        "tool.started",
        {
          toolCallId: "demo-running-tool-1",
          toolName: "file_edit",
          arguments: { path: "apps/web/src/pages/SettingsPage.tsx" },
        },
        minutesAgo(1),
      ),
    ],
    [FAILED_EXECUTION_ID]: [
      makeEvent(
        "execution.created",
        { task: FAILED_TASK, agentId: WRITER_AGENT_ID },
        minutesAgo(60 * 20),
        "control-plane",
      ),
      makeEvent(
        "agent.started",
        { agentId: WRITER_AGENT_ID, harnessVersion: "0.1.0" },
        minutesAgo(60 * 20),
      ),
      makeEvent(
        "model.requested",
        { provider: "gemini", model: "gemini-2.5-flash", requestId: "demo-failed-req-1" },
        minutesAgo(60 * 20),
      ),
      makeEvent(
        "execution.failed",
        {
          error: {
            code: "provider_rate_limited",
            message: "The provider rate limit was reached before a completion was returned.",
          },
          reason: "model_error",
          errorKind: "expected",
          iterations: 1,
          modelRequests: 1,
          toolCalls: 0,
        },
        minutesAgo(60 * 20 - 4),
      ),
    ],
  };

  const workers: Worker[] = [
    {
      id: "66666666-6666-4666-8666-666666666661",
      organizationId: DEMO_ORG_ID,
      name: "demo-worker-1",
      status: "online",
      health: "healthy",
      capabilities: { runtime: "docker", region: "local" },
      activeExecutions: 1,
      lastHeartbeatAt: minutesAgo(0),
      connectedAt: minutesAgo(60 * 6),
      disconnectedAt: null,
      createdAt: minutesAgo(60 * 24 * 7),
      updatedAt: minutesAgo(0),
    },
    {
      id: "66666666-6666-4666-8666-666666666662",
      organizationId: DEMO_ORG_ID,
      name: "gpu-worker-2",
      status: "offline",
      health: "unknown",
      capabilities: { runtime: "docker", gpu: true },
      activeExecutions: 0,
      lastHeartbeatAt: minutesAgo(48),
      connectedAt: minutesAgo(60 * 24 * 2),
      disconnectedAt: minutesAgo(48),
      createdAt: minutesAgo(60 * 24 * 3),
      updatedAt: minutesAgo(48),
    },
  ];

  return { organizations: [org], agents, executions, events, providers, models, workers };
}

function load(): DemoState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return seed();
    const parsed = JSON.parse(raw) as DemoState;
    if (!Array.isArray(parsed.agents) || !Array.isArray(parsed.executions) || !parsed.events)
      return seed();
    return parsed;
  } catch {
    return seed();
  }
}

function save(state: DemoState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function clone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function respond<T>(value: T, delay = 90): Promise<T> {
  return new Promise((resolve) => window.setTimeout(() => resolve(clone(value)), delay));
}

function bodyOf(options: RequestInit): Record<string, unknown> {
  if (!options.body) return {};
  try {
    return JSON.parse(String(options.body)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function string(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function classify(task: string): TaskRouteResult["taskKind"] {
  const value = task.toLowerCase();
  if (
    /(code|build|implement|debug|refactor|test|fix|repository|api|typescript|python|bug)/.test(
      value,
    )
  )
    return "coding";
  if (/(research|compare|investigate|analyse|analyze|tradeoffs|sources|evaluate)/.test(value))
    return "research";
  if (/(write|draft|document|summary|blog|email|report|copy|narrative)/.test(value))
    return "writing";
  if (/(image|poster|logo|creative|design|illustration)/.test(value)) return "creative";
  return "general";
}

function scoreAgent(agent: Agent, kind: TaskRouteResult["taskKind"]): number {
  const text =
    `${agent.name} ${agent.description ?? ""} ${JSON.stringify(agent.configuration)}`.toLowerCase();
  const weights: Record<TaskRouteResult["taskKind"], string[]> = {
    coding: ["coding", "tool-calls", "repository", "files", "tests", "build", "debug"],
    research: ["research", "citations", "web", "sources"],
    writing: ["writing", "draft", "editorial", "document"],
    creative: ["design", "vision", "creative", "image"],
    general: ["general", "assistant", "planning"],
  };
  return weights[kind].reduce(
    (score, term) => score + (text.includes(term) ? 3 : 0),
    agent.status === "active" ? 1 : -10,
  );
}

function resolveRoute(
  task: string,
  manual: Record<string, unknown> | undefined,
  state: DemoState,
): TaskRouteResult {
  const kind = classify(task);
  const manualAgentId = string(manual?.agentId);
  const selected = manualAgentId
    ? (state.agents.find((a) => a.id === manualAgentId) ?? null)
    : ([...state.agents].sort((a, b) => scoreAgent(b, kind) - scoreAgent(a, kind))[0] ?? null);
  const selectedConfig = selected ? record(selected.configuration) : {};
  const manualConnectionId = string(manual?.providerConnectionId);
  const provider = string(manual?.provider, string(selectedConfig.modelProvider)) || null;
  const model = string(manual?.model, string(selectedConfig.model)) || null;
  const connection =
    (manualConnectionId
      ? state.providers.find((p) => p.id === manualConnectionId && p.status === "active")
      : undefined) ??
    state.providers.find((p) => p.status === "active" && p.type === provider) ??
    null;
  const discovered =
    state.models.find(
      (m) => m.modelId === model && m.providerConnectionId === connection?.id && m.available,
    ) ?? null;
  const warnings: string[] = [];
  if (!selected) warnings.push("No agent is available. Create or activate an agent first.");
  if (selected && selected.status !== "active")
    warnings.push(`${selected.name} is ${selected.status}. Choose an active agent.`);
  if (!provider || !model) warnings.push("No provider/model is configured for this selection.");
  else if (!connection) warnings.push(`No active ${provider} connection is configured.`);
  else if (!discovered) warnings.push(`${model} is not available through ${provider}.`);
  const candidateCapabilities = (modelRecord: ProviderModel | null | undefined) => {
    const caps = record(modelRecord?.capabilities);
    return {
      streaming: caps.streaming !== false,
      toolCalls: caps.toolCalls === true,
      structuredOutput: caps.structuredOutput === true,
    };
  };
  const complexity = task.length > 240 ? "complex" : task.length > 80 ? "moderate" : "simple";
  const requiresTools = /(code|build|implement|debug|refactor|test|fix|repository|file)/.test(
    task.toLowerCase(),
  );
  const requiredCapabilities: Array<"tools" | "streaming" | "structured_output"> = [];
  if (requiresTools) requiredCapabilities.push("tools");
  if (complexity !== "simple" || kind === "coding") requiredCapabilities.push("streaming");
  if (kind === "research" || /json|structured/.test(task.toLowerCase())) {
    requiredCapabilities.push("structured_output");
  }
  const candidateIncompatibilities = (
    capabilities: ReturnType<typeof candidateCapabilities>,
  ): string[] => {
    const issues: string[] = [];
    if (requiredCapabilities.includes("tools") && !capabilities.toolCalls) {
      issues.push("Model does not support tool calls required by this task.");
    }
    if (requiredCapabilities.includes("streaming") && !capabilities.streaming) {
      issues.push("Model does not support streaming for this task.");
    }
    if (requiredCapabilities.includes("structured_output") && !capabilities.structuredOutput) {
      issues.push("Model does not advertise structured output support.");
    }
    return issues;
  };
  const primary: TaskRouteCandidate | null =
    provider && model && warnings.length === 0 && connection
      ? (() => {
          const capabilities = candidateCapabilities(discovered);
          const incompatibilities = candidateIncompatibilities(capabilities);
          return {
            provider,
            model,
            displayName: discovered?.displayName || model,
            providerConnectionId: connection.id,
            capabilities,
            score: 10,
            reason: `Selected for ${kind} work.`,
            incompatibilities,
            warnings: [...incompatibilities],
          };
        })()
      : null;
  const manualSelection = Boolean(
    manual?.provider || manual?.model || manual?.providerConnectionId,
  );
  const fallbacks: TaskRouteCandidate[] =
    connection && !manualSelection
      ? state.models
          .filter(
            (m) =>
              m.available &&
              m.providerConnectionId === connection.id &&
              m.modelId !== model &&
              candidateIncompatibilities(candidateCapabilities(m)).length === 0,
          )
          .sort((a, b) => a.modelId.localeCompare(b.modelId))
          .slice(0, 3)
          .map((m) => {
            const capabilities = candidateCapabilities(m);
            const incompatibilities = candidateIncompatibilities(capabilities);
            return {
              provider: connection.type,
              model: m.modelId,
              displayName: m.displayName || m.modelId,
              providerConnectionId: connection.id,
              capabilities,
              score: 5,
              reason: "Compatible fallback model.",
              incompatibilities,
              warnings: [...incompatibilities],
            };
          })
      : [];
  if (primary && manualSelection && primary.incompatibilities.length > 0) {
    const details = primary.incompatibilities.join(" ");
    const reason = `Manual model selection is not available: ${details}`;
    return {
      mode: "manual",
      taskKind: kind,
      analysis: {
        kind,
        complexity,
        requiresTools,
        estimatedContextTokens: Math.max(1, Math.ceil(task.length * 1.3)),
        requiredCapabilities,
      },
      agent: selected
        ? {
            id: selected.id,
            name: selected.name,
            status: selected.status,
          }
        : null,
      provider,
      model,
      providerConnectionId: connection?.id ?? null,
      primary: null,
      fallbacks: [],
      reason,
      compatible: false,
      warnings: [reason, ...warnings],
    };
  }
  return {
    mode: manualSelection ? "manual" : "automatic",
    taskKind: kind,
    analysis: {
      kind,
      complexity,
      requiresTools,
      estimatedContextTokens: Math.max(1, Math.ceil(task.length * 1.3)),
      requiredCapabilities,
    },
    agent: selected
      ? {
          id: selected.id,
          name: selected.name,
          status: selected.status,
        }
      : null,
    provider,
    model,
    providerConnectionId: connection?.id ?? null,
    primary,
    fallbacks,
    reason: manual
      ? "You chose this agent, provider, and model for the task."
      : `Kairo matched this ${kind} task to ${selected?.name ?? "the best available agent"}.`,
    compatible: warnings.length === 0 && (primary?.incompatibilities.length ?? 0) === 0,
    warnings: [...warnings, ...(primary?.incompatibilities ?? [])],
  };
}

function stableUuid(seedValue: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const hex: string[] = [];
  for (let i = 0; i < seedValue.length; i += 1) {
    const code = seedValue.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
    hex.push(h1.toString(16).padStart(8, "0"), h2.toString(16).padStart(8, "0"));
  }
  const raw = hex.join("").slice(0, 32).split("");
  raw[12] = "4";
  raw[16] = ((Number.parseInt(raw[16] ?? "8", 16) & 0x3) | 0x8).toString(16);
  const s = raw.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

function jobStatusFor(status: Execution["status"]): JobStatus {
  switch (status) {
    case "queued":
    case "analysing":
    case "routing":
      return "queued";
    case "starting":
      return "accepted";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "running";
  }
}

function deriveJobs(state: DemoState): Job[] {
  const onlineWorker = state.workers.find((w) => w.status === "online") ?? null;
  return [...state.executions]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((execution) => {
      const status = jobStatusFor(execution.status);
      const leased = status !== "queued";
      return {
        id: stableUuid(`job:${execution.id}`),
        organizationId: execution.organizationId,
        executionId: execution.id,
        agentId: execution.agentId,
        status,
        requiredCapabilities: {},
        workerId: leased ? (onlineWorker?.id ?? state.workers[0]?.id ?? null) : null,
        leaseId: leased ? stableUuid(`lease:${execution.id}`) : null,
        attempt: leased ? 1 : 0,
        maxAttempts: 3,
        leaseExpiresAt:
          leased && status !== "completed" && status !== "failed" ? minutesAhead(5) : null,
        lastLeaseRenewedAt: leased ? execution.updatedAt : null,
        claimedAt: leased ? (execution.startedAt ?? execution.createdAt) : null,
        acceptedAt: leased ? (execution.startedAt ?? execution.createdAt) : null,
        startedAt: execution.startedAt,
        finishedAt: execution.finishedAt,
        cancellationRequestedAt: execution.cancellationRequestedAt,
        cancellationReason: execution.cancellationReason,
        failureCode: execution.failureCode,
        createdAt: execution.createdAt,
        updatedAt: execution.updatedAt,
      };
    });
}

function toPlanModel(candidate: TaskRouteCandidate) {
  return {
    provider: candidate.provider,
    model: candidate.model,
    providerConnectionId: candidate.providerConnectionId,
    score: candidate.score,
    reason: candidate.reason,
  };
}

function buildDemoPlan(
  route: TaskRouteResult,
  agentId: string | null,
  createdAt: string,
): ExecutionPlan | null {
  if (!route.primary) return null;
  return {
    schemaVersion: "1.0.0",
    mode: route.mode,
    taskKind: route.taskKind,
    complexity: route.analysis.complexity,
    requiresTools: route.analysis.requiresTools,
    estimatedContextTokens: route.analysis.estimatedContextTokens,
    selectedAgentId: agentId,
    primary: toPlanModel(route.primary),
    fallbacks: route.fallbacks.slice(0, 8).map(toPlanModel),
    reason: route.reason.slice(0, 500),
    warnings: route.warnings.slice(0, 32).map((w) => w.slice(0, 500)),
    createdAt,
  };
}

function generateWorkerToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function allowedProviderSettings(type: ProviderConnection["type"], input: Record<string, unknown>) {
  const settings: Record<string, unknown> = {};
  if (
    typeof input.timeoutSeconds === "number" &&
    Number.isFinite(input.timeoutSeconds) &&
    input.timeoutSeconds >= 1 &&
    input.timeoutSeconds <= 300
  ) {
    settings.timeoutSeconds = input.timeoutSeconds;
  }
  if (
    type === "openai" &&
    typeof input.organization === "string" &&
    /^[A-Za-z0-9_-]+$/.test(input.organization)
  ) {
    settings.organization = input.organization;
  }
  return settings;
}

export async function resetDemoState(): Promise<void> {
  localStorage.removeItem(STORAGE_KEY);
}

export async function advanceDemoExecution(executionId: string): Promise<void> {
  const state = load();
  const execution = state.executions.find((e) => e.id === executionId);
  if (
    !execution ||
    ["completed", "failed", "cancelled", "waiting_for_user"].includes(execution.status)
  ) {
    return;
  }
  const now = new Date().toISOString();
  const events = state.events[executionId] ?? [];
  state.events[executionId] = events;

  if (execution.status === "cancelling") {
    execution.status = "cancelled";
    execution.finishedAt = now;
    execution.updatedAt = now;
    events.push(
      makeEvent(
        "execution.cancelled",
        { reason: execution.cancellationReason ?? "cancelled" },
        now,
        "control-plane",
      ),
    );
    save(state);
    return;
  }

  if (execution.cancellationRequestedAt) return;

  const emitted: ExecutionEvent[] = [];
  const toolStarts = events.filter((e) => e.type === "tool.started");
  const toolCompletions = events.filter(
    (e) => e.type === "tool.completed" || e.type === "tool.failed",
  );
  const demoTools = [
    {
      toolName: "file_read",
      arguments: { path: "README.md" },
      output: "Read 142 lines of README.md",
      durationMs: 310,
    },
    {
      toolName: "file_edit",
      arguments: { path: "src/App.tsx", change: "add requested behaviour" },
      output: "Updated 1 file (src/App.tsx)",
      durationMs: 860,
    },
  ];

  const firstTool = demoTools[0];
  if (!firstTool) return;

  if (!events.some((e) => e.type === "agent.started")) {
    execution.status = "starting";
    execution.startedAt = now;
    emitted.push(
      makeEvent("agent.started", { agentId: execution.agentId, harnessVersion: "0.1.0" }, now),
    );
  } else if (!events.some((e) => e.type === "model.responded")) {
    execution.status = "running";
    if (!events.some((e) => e.type === "model.requested")) {
      emitted.push(
        makeEvent(
          "model.requested",
          { provider: "anthropic", model: "claude-sonnet-4-5", requestId: `${executionId}-req-1` },
          now,
        ),
      );
    }
    emitted.push(
      makeEvent(
        "model.responded",
        {
          requestId: `${executionId}-req-1`,
          decisionType: "tool_calls",
          finishReason: "tool_calls",
          toolNames: ["file_read"],
          usage: { input_tokens: 1840, output_tokens: 220 },
        },
        now,
      ),
    );
  } else if (toolStarts.length < demoTools.length && toolCompletions.length >= toolStarts.length) {
    execution.status = "running";
    const spec = demoTools[toolStarts.length] ?? firstTool;
    emitted.push(
      makeEvent(
        "tool.started",
        {
          toolCallId: `${executionId}-tool-${toolStarts.length + 1}`,
          toolName: spec.toolName,
          arguments: spec.arguments,
        },
        now,
      ),
    );
  } else if (toolCompletions.length < toolStarts.length) {
    const completedIds = new Set(toolCompletions.map((e) => string(record(e.payload).toolCallId)));
    const open = [...toolStarts]
      .reverse()
      .find((e) => !completedIds.has(string(record(e.payload).toolCallId)));
    const openId = open ? string(record(open.payload).toolCallId) : `${executionId}-tool-1`;
    const openName = open ? string(record(open.payload).toolName, "file_read") : "file_read";
    const spec = demoTools.find((t) => t.toolName === openName) ?? firstTool;
    emitted.push(
      makeEvent(
        "tool.completed",
        {
          toolCallId: openId,
          toolName: openName,
          durationMs: spec.durationMs,
          output: spec.output,
        },
        now,
      ),
    );
  } else {
    execution.status = "completed";
    execution.finishedAt = now;
    emitted.push(
      makeEvent(
        "model.responded",
        {
          requestId: `${executionId}-req-2`,
          decisionType: "final",
          finishReason: "stop",
          toolNames: [],
          usage: { input_tokens: 4820, output_tokens: 710 },
        },
        now,
      ),
    );
    emitted.push(
      makeEvent(
        "execution.completed",
        {
          output: `Demo execution finished. Kairo selected an agent and model, prepared an isolated workspace, and completed the requested work for: "${execution.task}". Connect a control plane to run real executions.`,
          iterations: 3,
          modelRequests: 2,
          toolCalls: toolCompletions.length,
          usage: { input_tokens: 4820, output_tokens: 710 },
          checkpointCount: 0,
          lastCheckpointId: null,
        },
        now,
      ),
    );
  }

  events.push(...emitted);
  execution.updatedAt = now;
  save(state);
}

export async function demoApi<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const body = bodyOf(options);
  const state = load();
  const url = path.split("?")[0] ?? path;
  const parts = url.split("/").filter(Boolean);

  if (url === "/v1/auth/login" && method === "POST") {
    return respond({ token: "demo-token", expiresAt: minutesAhead(60 * 24), user: DEMO_USER } as T);
  }
  if (url === "/v1/auth/register" && method === "POST") {
    return respond(DEMO_USER as T);
  }
  if (url === "/v1/auth/logout" && method === "POST") {
    return respond(undefined as T);
  }
  if (url === "/v1/organizations" && method === "GET") {
    return respond({ organizations: state.organizations } as T);
  }
  if (url === "/v1/organizations" && method === "POST") {
    const org: Organization = {
      id: crypto.randomUUID(),
      name: string(body.name, "New organization"),
      role: "owner",
      createdAt: new Date().toISOString(),
    };
    state.organizations.push(org);
    save(state);
    return respond(org as T);
  }

  if (parts[0] === "v1" && parts[1] === "organizations") {
    const resource = parts[3];
    const id = parts[4];
    const action = parts[5];

    if (resource === "task-route" && method === "POST") {
      return respond(
        resolveRoute(string(body.task), body.manual ? record(body.manual) : undefined, state) as T,
      );
    }

    if (resource === "jobs" && !id && method === "GET") {
      return respond({ jobs: deriveJobs(state) } as T);
    }
    if (resource === "jobs" && id && method === "GET") {
      const found = deriveJobs(state).find((j) => j.id === id);
      if (!found) throw new ApiError({ code: "NOT_FOUND", message: "Job not found" }, 404);
      return respond(found as T);
    }

    if (resource === "agents" && !id && method === "GET") {
      return respond({ agents: state.agents } as T);
    }
    if (resource === "agents" && !id && method === "POST") {
      const agent: Agent = {
        id: crypto.randomUUID(),
        organizationId: parts[2] ?? DEMO_ORG_ID,
        createdByUserId: DEMO_USER.id,
        name: string(body.name, "New agent"),
        description: typeof body.description === "string" ? body.description : null,
        status: "active",
        configuration: record(body.configuration),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.agents.unshift(agent);
      save(state);
      return respond(agent as T);
    }
    if (resource === "agents" && id && action === "status" && method === "PATCH") {
      const found = state.agents.find((a) => a.id === id);
      if (!found) throw new Error("Agent not found");
      found.status = string(body.status, "active") as Agent["status"];
      found.updatedAt = new Date().toISOString();
      save(state);
      return respond(found as T);
    }
    if (resource === "agents" && id && method === "GET") {
      const found = state.agents.find((a) => a.id === id);
      if (!found) throw new Error("Agent not found");
      return respond(found as T);
    }
    if (resource === "agents" && id && method === "PATCH") {
      const found = state.agents.find((a) => a.id === id);
      if (!found) throw new Error("Agent not found");
      if (typeof body.name === "string" && body.name.trim()) found.name = body.name.trim();
      if (body.description !== undefined) {
        found.description = typeof body.description === "string" ? body.description : null;
      }
      if (body.configuration !== undefined) {
        found.configuration = record(body.configuration);
      }
      found.updatedAt = new Date().toISOString();
      save(state);
      return respond(found as T);
    }

    if (resource === "executions" && !id && method === "GET") {
      return respond({
        executions: [...state.executions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      } as T);
    }
    if (resource === "executions" && !id && method === "POST") {
      const now = new Date().toISOString();
      const taskText = string(body.task);
      const manualInput: Record<string, unknown> = body.manual ? { ...record(body.manual) } : {};
      if (string(body.agentId)) manualInput.agentId = string(body.agentId);
      const route = resolveRoute(
        taskText,
        Object.keys(manualInput).length > 0 ? manualInput : undefined,
        state,
      );
      const fallbackAgent =
        state.agents.find((a) => a.status === "active") ?? state.agents[0] ?? null;
      const agentId = route.agent?.id ?? fallbackAgent?.id ?? DEMO_ORG_ID;
      const execution: Execution = {
        id: crypto.randomUUID(),
        organizationId: parts[2] ?? DEMO_ORG_ID,
        agentId,
        requestedByUserId: DEMO_USER.id,
        status: "queued",
        task: taskText,
        correlationId: string(body.correlationId) || crypto.randomUUID(),
        startedAt: null,
        finishedAt: null,
        cancellationRequestedAt: null,
        cancellationReason: null,
        failureCode: null,
        executionPlan: buildDemoPlan(route, agentId, now),
        createdAt: now,
        updatedAt: now,
      };
      state.executions.unshift(execution);
      state.events[execution.id] = [
        makeEvent(
          "execution.created",
          { task: execution.task, agentId: execution.agentId },
          now,
          "control-plane",
        ),
      ];
      save(state);
      return respond(execution as T);
    }
    if (resource === "executions" && id && action === "events" && method === "GET") {
      return respond({ events: state.events[id] ?? [] } as T);
    }
    if (resource === "executions" && id && action === "interrupt" && method === "POST") {
      if (string(body.scope) !== "generation") {
        throw new ApiError(
          { code: "VALIDATION_ERROR", message: "Generation interrupt scope is required" },
          400,
        );
      }
      const rawReason = body.reason === undefined ? undefined : string(body.reason);
      if (rawReason !== undefined && rawReason.trim().length > 500) {
        throw new ApiError(
          { code: "VALIDATION_ERROR", message: "Interrupt reason is too long" },
          400,
        );
      }
      const found = state.executions.find((e) => e.id === id);
      if (!found) {
        throw new ApiError({ code: "NOT_FOUND", message: "Execution not found" }, 404);
      }
      if (["completed", "failed", "cancelled"].includes(found.status)) {
        throw new ApiError(
          { code: "EXECUTION_FINISHED", message: "Execution is already finished" },
          409,
        );
      }
      if (found.cancellationRequestedAt || found.status === "cancelling") {
        throw new ApiError(
          {
            code: "EXECUTION_CANCELLING",
            message: "Execution cancellation is already in progress",
          },
          409,
        );
      }
      if (found.status === "waiting_for_user") {
        return respond(found as T);
      }
      if (["queued", "analysing", "routing"].includes(found.status)) {
        throw new ApiError(
          {
            code: "EXECUTION_NOT_LEASED",
            message: "Execution does not have an active job lease to interrupt",
          },
          409,
        );
      }
      const now = new Date().toISOString();
      found.status = "waiting_for_user";
      found.updatedAt = now;
      const events = state.events[id] ?? [];
      events.push(
        makeEvent(
          "execution.generation.interrupted",
          { reason: rawReason?.trim() || "user_interrupt" },
          now,
          "harness",
        ),
      );
      state.events[id] = events;
      save(state);
      return respond(found as T);
    }
    if (resource === "executions" && id && action === "cancel" && method === "POST") {
      const found = state.executions.find((e) => e.id === id);
      if (!found) {
        throw new ApiError({ code: "NOT_FOUND", message: "Execution not found" }, 404);
      }
      if (["completed", "failed", "cancelled"].includes(found.status)) {
        throw new ApiError(
          { code: "EXECUTION_FINISHED", message: "Execution is already finished" },
          409,
        );
      }
      const rawReason = body.reason === undefined ? undefined : string(body.reason);
      if (rawReason !== undefined && rawReason.trim().length > 500) {
        throw new ApiError(
          { code: "VALIDATION_ERROR", message: "Cancellation reason is too long" },
          400,
        );
      }
      const reason = rawReason?.trim() || "Cancelled from Kairo UI";
      const now = new Date().toISOString();
      const events = state.events[id] ?? [];
      state.events[id] = events;

      if (found.status === "queued") {
        found.status = "cancelled";
        found.cancellationRequestedAt = now;
        found.cancellationReason = reason;
        found.finishedAt = now;
        found.updatedAt = now;
        events.push(
          makeEvent(
            "execution.cancelled",
            { reason: found.cancellationReason },
            now,
            "control-plane",
          ),
        );
        save(state);
        return respond(found as T);
      }

      if (!found.cancellationRequestedAt) {
        found.cancellationRequestedAt = now;
        found.cancellationReason = reason;
        found.status = "cancelling";
        found.updatedAt = now;
        events.push(makeEvent("execution.cancelling", { reason }, now, "control-plane"));
        save(state);
      }
      return respond(found as T);
    }
    if (resource === "executions" && id && method === "GET") {
      const found = state.executions.find((e) => e.id === id);
      if (!found) throw new Error("Execution not found");
      return respond(found as T);
    }

    if (resource === "providers" && !id && method === "GET") {
      return respond({ connections: state.providers } as T);
    }
    if (resource === "providers" && !id && method === "POST") {
      const type = string(body.type, "openai") as ProviderConnection["type"];
      const connection: ProviderConnection = {
        id: crypto.randomUUID(),
        organizationId: parts[2] ?? DEMO_ORG_ID,
        type,
        name: string(body.name, type),
        status: "active",
        baseUrlConfigured: string(body.baseUrl).length > 0,
        hasCredential: string(body.credential).length > 0,
        settings: allowedProviderSettings(type, record(body.settings)),
        validationStatus: "unknown",
        validationCode: null,
        discoveredModelCount: 0,
        lastValidatedAt: null,
        credentialUpdatedAt: string(body.credential) ? new Date().toISOString() : null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.providers.push(connection);
      save(state);
      return respond(connection as T);
    }
    if (resource === "providers" && id && action === "credential" && method === "PATCH") {
      const found = state.providers.find((p) => p.id === id);
      if (!found) throw new Error("Provider not found");
      const credential = string(body.credential).trim();
      if (!credential) {
        throw new ApiError({ code: "VALIDATION_ERROR", message: "API key is required" }, 400);
      }
      const now = new Date().toISOString();
      found.hasCredential = true;
      found.credentialUpdatedAt = now;
      found.validationStatus = "unknown";
      found.validationCode = null;
      found.updatedAt = now;
      save(state);
      return respond(found as T);
    }
    if (resource === "providers" && id && !action && method === "PATCH") {
      const found = state.providers.find((p) => p.id === id);
      if (!found) throw new Error("Provider not found");
      if (typeof body.name === "string" && body.name.trim()) found.name = body.name.trim();
      if (body.status === "active" || body.status === "disabled") found.status = body.status;
      if (typeof body.baseUrl === "string") {
        found.baseUrlConfigured = body.baseUrl.trim().length > 0;
      }
      if (body.settings !== undefined) {
        found.settings = allowedProviderSettings(found.type, record(body.settings));
      }
      found.updatedAt = new Date().toISOString();
      save(state);
      return respond(found as T);
    }
    if (resource === "providers" && id && action === "validate" && method === "POST") {
      const found = state.providers.find((p) => p.id === id);
      if (!found) throw new Error("Provider not found");
      const ok = found.status === "active" && (found.hasCredential || found.type === "ollama");
      found.validationStatus = ok ? "valid" : "invalid";
      found.validationCode = ok
        ? "VALID"
        : found.status !== "active"
          ? "PROVIDER_UNAVAILABLE"
          : "PROVIDER_UNAUTHORIZED";
      found.lastValidatedAt = new Date().toISOString();
      found.updatedAt = found.lastValidatedAt;
      save(state);
      const result: ProviderValidationResult = {
        ok,
        code: found.validationCode,
        message: ok
          ? "Connection verified with the provider."
          : "Provider rejected the connection settings.",
        checkedAt: found.lastValidatedAt,
        status: ok ? "valid" : "invalid",
      };
      return respond(result as T);
    }
    if (resource === "providers" && id && action === "models" && method === "GET") {
      return respond({ models: state.models.filter((m) => m.providerConnectionId === id) } as T);
    }
    if (
      resource === "providers" &&
      id &&
      ((action === "discover" && !parts[6]) || (action === "models" && parts[6] === "discover")) &&
      method === "POST"
    ) {
      const found = state.providers.find((p) => p.id === id);
      if (!found) throw new Error("Provider not found");
      const existing = state.models.filter((m) => m.providerConnectionId === id);
      if (existing.length === 0) {
        const now = new Date().toISOString();
        state.models.push({
          id: crypto.randomUUID(),
          providerConnectionId: id,
          modelId: found.type === "ollama" ? "qwen2.5-coder:7b" : `${found.type}-model-1`,
          displayName: `${found.type} model 1`,
          capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
          available: true,
          discoveredAt: now,
          lastSeenAt: now,
        });
      }
      const models = state.models.filter((m) => m.providerConnectionId === id);
      found.discoveredModelCount = models.length;
      found.validationStatus = "valid";
      found.validationCode = "VALID";
      found.lastValidatedAt = new Date().toISOString();
      found.updatedAt = found.lastValidatedAt;
      save(state);
      const result: ProviderDiscoveryResult = {
        ok: true,
        code: "VALID",
        message: `Discovered ${models.length} ${models.length === 1 ? "model" : "models"}.`,
        checkedAt: found.lastValidatedAt,
        status: "valid",
        models,
      };
      return respond(result as T);
    }

    if (resource === "workers" && !id && method === "GET") {
      return respond({ workers: state.workers } as T);
    }
    if (resource === "workers" && !id && method === "POST") {
      const worker: Worker = {
        id: crypto.randomUUID(),
        organizationId: parts[2] ?? DEMO_ORG_ID,
        name: string(body.name, "new-worker"),
        status: "pending",
        health: "unknown",
        capabilities: {},
        activeExecutions: 0,
        lastHeartbeatAt: null,
        connectedAt: null,
        disconnectedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      state.workers.push(worker);
      save(state);
      return respond({ worker, token: generateWorkerToken() } as T);
    }
    if (resource === "workers" && id && action === "credential" && method === "POST") {
      const found = state.workers.find((w) => w.id === id);
      if (!found) throw new ApiError({ code: "NOT_FOUND", message: "Worker not found" }, 404);
      found.updatedAt = new Date().toISOString();
      save(state);
      return respond({ worker: found, token: generateWorkerToken() } as T);
    }
    if (resource === "workers" && id && method === "PATCH") {
      const found = state.workers.find((w) => w.id === id);
      if (!found) throw new Error("Worker not found");
      if (typeof body.enabled === "boolean") found.status = body.enabled ? "pending" : "disabled";
      found.updatedAt = new Date().toISOString();
      save(state);
      return respond(found as T);
    }
  }

  throw new Error(`Demo mode does not implement ${method} ${url}`);
}
