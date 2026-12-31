import { z } from "zod";
import type { Execution, ExecutionEvent, ExecutionStatus } from "../api/types";

export const EXECUTION_LIVE_SUBPROTOCOL = "bearer";

export const ExecutionStatusLiveSchema = z.enum([
  "queued",
  "analysing",
  "routing",
  "starting",
  "running",
  "waiting_for_tool",
  "waiting_for_user",
  "cancelling",
  "recovering",
  "completed",
  "failed",
  "cancelled",
]) satisfies z.ZodType<ExecutionStatus>;

export const ExecutionSummaryLiveSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  agentId: z.string().uuid(),
  requestedByUserId: z.string().uuid().nullable(),
  status: ExecutionStatusLiveSchema,
  task: z.string(),
  correlationId: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  cancellationRequestedAt: z.string().nullable(),
  cancellationReason: z.string().nullable(),
  failureCode: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<Execution>;

export const ExecutionEventLiveSchema = z.object({
  eventId: z.string().uuid(),
  type: z.string().min(1),
  schemaVersion: z.string().min(1),
  occurredAt: z.string(),
  correlationId: z.string().nullable(),
  causationId: z.string().nullable(),
  source: z.object({
    component: z.string().min(1),
    instanceId: z.string().nullable(),
  }),
  payload: z.record(z.string(), z.unknown()),
  receivedAt: z.string(),
}) satisfies z.ZodType<ExecutionEvent>;

export const ExecutionLiveServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    execution: ExecutionSummaryLiveSchema,
    events: z.array(ExecutionEventLiveSchema),
  }),
  z.object({
    type: z.literal("event"),
    event: ExecutionEventLiveSchema,
  }),
  z.object({
    type: z.literal("execution"),
    execution: ExecutionSummaryLiveSchema,
  }),
  z.object({
    type: z.literal("pong"),
    at: z.string(),
  }),
]);

export type ExecutionLiveServerMessage = z.infer<typeof ExecutionLiveServerMessageSchema>;

export type ExecutionLiveStatus = "idle" | "connecting" | "live" | "reconnecting";

export function buildExecutionLiveUrl(
  apiBase: string,
  organizationId: string,
  executionId: string,
): string {
  const trimmed = apiBase.trim().replace(/\/+$/, "");
  let wsBase: string;
  if (trimmed.startsWith("wss://") || trimmed.startsWith("ws://")) {
    wsBase = trimmed;
  } else if (trimmed.startsWith("https://")) {
    wsBase = `wss://${trimmed.slice("https://".length)}`;
  } else if (trimmed.startsWith("http://")) {
    wsBase = `ws://${trimmed.slice("http://".length)}`;
  } else if (trimmed.startsWith("/") && typeof window !== "undefined") {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    wsBase = `${protocol}//${window.location.host}${trimmed}`;
  } else {
    wsBase = trimmed.replace(/^http/i, "ws");
  }
  return `${wsBase}/v1/organizations/${encodeURIComponent(organizationId)}/executions/${encodeURIComponent(executionId)}/live`;
}

export function parseExecutionLiveMessage(raw: unknown): ExecutionLiveServerMessage | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = ExecutionLiveServerMessageSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function compareEvents(left: ExecutionEvent, right: ExecutionEvent): number {
  const byOccurred = left.occurredAt.localeCompare(right.occurredAt);
  if (byOccurred !== 0) return byOccurred;
  const byReceived = left.receivedAt.localeCompare(right.receivedAt);
  if (byReceived !== 0) return byReceived;
  return left.eventId.localeCompare(right.eventId);
}

export function mergeExecutionEvents(
  existing: readonly ExecutionEvent[],
  incoming: readonly ExecutionEvent[],
): ExecutionEvent[] {
  if (incoming.length === 0 && existing.length === 0) return [];
  const byId = new Map<string, ExecutionEvent>();
  for (const event of existing) {
    if (!byId.has(event.eventId)) byId.set(event.eventId, event);
  }
  for (const event of incoming) {
    byId.set(event.eventId, event);
  }
  const merged = [...byId.values()].sort(compareEvents);
  if (
    merged.length === existing.length &&
    merged.every((event, index) => event === existing[index])
  ) {
    return existing as ExecutionEvent[];
  }
  return merged;
}

export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const normalizedAttempt = Math.max(0, Math.floor(attempt));
  const base = Math.min(15_000, 500 * 2 ** Math.min(normalizedAttempt, 6));
  const jitter = 0.75 + Math.min(1, Math.max(0, random())) * 0.5;
  return Math.round(base * jitter);
}
