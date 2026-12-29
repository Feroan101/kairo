export type AgentStatus = "active" | "paused" | "archived";
export type ExecutionStatus =
  | "queued"
  | "analysing"
  | "routing"
  | "starting"
  | "running"
  | "waiting_for_tool"
  | "waiting_for_user"
  | "cancelling"
  | "recovering"
  | "completed"
  | "failed"
  | "cancelled";
export type WorkerStatus = "pending" | "online" | "offline" | "disabled";
export type WorkerHealth = "unknown" | "healthy" | "degraded";

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}
export interface LoginResponse {
  token: string;
  expiresAt: string;
  user: User;
}
export interface Organization {
  id: string;
  name: string;
  role?: "owner" | "admin" | "member";
  createdAt: string;
}
export interface Agent {
  id: string;
  organizationId: string;
  createdByUserId: string | null;
  name: string;
  description: string | null;
  status: AgentStatus;
  configuration: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
export interface Execution {
  id: string;
  organizationId: string;
  agentId: string;
  requestedByUserId: string | null;
  status: ExecutionStatus;
  task: string;
  correlationId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancellationRequestedAt: string | null;
  cancellationReason: string | null;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface ExecutionEvent {
  eventId: string;
  type: string;
  schemaVersion: string;
  occurredAt: string;
  correlationId: string | null;
  causationId: string | null;
  source: { component: string; instanceId: string | null };
  payload: Record<string, unknown>;
  receivedAt: string;
}
export interface Worker {
  id: string;
  organizationId: string;
  name: string;
  status: WorkerStatus;
  health: WorkerHealth;
  capabilities: Record<string, unknown>;
  activeExecutions: number;
  lastHeartbeatAt: string | null;
  connectedAt: string | null;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface ProviderConnection {
  id: string;
  organizationId: string;
  type: "anthropic" | "gemini" | "ollama" | "openai";
  name: string;
  status: "active" | "disabled";
  baseUrlConfigured: boolean;
  hasCredential: boolean;
  settings: Record<string, unknown>;
  validationStatus: "unknown" | "valid" | "invalid";
  validationCode: string | null;
  discoveredModelCount: number;
  lastValidatedAt: string | null;
  credentialUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface ProviderModel {
  id: string;
  providerConnectionId: string;
  modelId: string;
  displayName: string;
  capabilities: Record<string, unknown>;
  available: boolean;
  discoveredAt: string;
  lastSeenAt: string;
}

export interface TaskRouteCandidate {
  provider: string;
  model: string;
  displayName: string;
  providerConnectionId: string | null;
  capabilities: {
    streaming: boolean;
    toolCalls: boolean;
    structuredOutput: boolean;
  };
  score: number;
  reason: string;
  incompatibilities: string[];
  warnings: string[];
}

export interface TaskRouteResult {
  mode: "automatic" | "manual";
  taskKind: "research" | "coding" | "writing" | "creative" | "general";
  analysis: {
    kind: "research" | "coding" | "writing" | "creative" | "general";
    complexity: "simple" | "moderate" | "complex";
    requiresTools: boolean;
    estimatedContextTokens: number;
    requiredCapabilities: Array<"tools" | "streaming" | "structured_output">;
  };
  agent: { id: string; name: string; status: AgentStatus } | null;
  provider: string | null;
  model: string | null;
  providerConnectionId: string | null;
  primary: TaskRouteCandidate | null;
  fallbacks: TaskRouteCandidate[];
  reason: string;
  compatible: boolean;
  warnings: string[];
}
