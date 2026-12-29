import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Cpu,
  FileCode2,
  Play,
  RotateCcw,
  Square,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../api/client";
import { advanceDemoExecution, isDemoMode } from "../api/demo";
import type { Agent, Execution, ExecutionEvent } from "../api/types";
import { Badge, Button, Empty, Panel } from "../components/ui";
import { useExecutionLive } from "../hooks/useExecutionLive";
import { mergeExecutionEvents } from "../lib/execution-live";
import { useAuth } from "../store/auth";
import { useDrafts } from "../store/drafts";
import { usePreferences } from "../store/preferences";

type ToolCall = {
  id: string;
  name: string;
  status: "running" | "complete" | "failed";
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  args: string;
  result?: string;
};
type GeneratedFile = { path: string; action: string };

function tone(status: string) {
  if (status === "completed") return "good" as const;
  if (status === "failed" || status === "cancelled") return "bad" as const;
  if (status === "running" || status === "starting" || status === "recovering")
    return "warn" as const;
  return "muted" as const;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function formatDuration(execution: Execution): string {
  const start = execution.startedAt ? new Date(execution.startedAt).getTime() : null;
  const end = execution.finishedAt ? new Date(execution.finishedAt).getTime() : Date.now();
  if (!start) return "-";
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function eventIcon(type: string) {
  if (type === "execution.completed")
    return <CheckCircle2 size={15} className="text-emerald-300" />;
  if (type === "execution.failed" || type === "execution.cancelled")
    return <CircleAlert size={15} className="text-red-300" />;
  if (type.includes("tool")) return <Wrench size={15} className="text-accent" />;
  if (type.includes("model")) return <Cpu size={15} className="text-sky-300" />;
  if (type.includes("agent")) return <Play size={15} className="text-violet-300" />;
  return <Activity size={15} className="text-muted" />;
}

function eventLabel(type: string): string {
  return type
    .split(".")
    .map((part) => part.replace(/_/g, " "))
    .join(" · ");
}

const ACTIVE_STATUSES = [
  "queued",
  "analysing",
  "routing",
  "starting",
  "running",
  "waiting_for_tool",
  "waiting_for_user",
  "cancelling",
  "recovering",
] as const;
const INTERRUPT_WINDOW_MS = 1500;

export function ExecutionDetailPage() {
  const { orgId = "", executionId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const nav = useNavigate();
  const qc = useQueryClient();
  const compactEvents = usePreferences((s) => s.compactEvents);
  const saveDraft = useDrafts((s) => s.save);
  const [interruptArmed, setInterruptArmed] = useState(false);
  const [interruptMessage, setInterruptMessage] = useState<string | null>(null);
  const lastEscAt = useRef(0);
  const interruptTimer = useRef<number | null>(null);
  const isActiveStatus = (status: Execution["status"]) =>
    (ACTIVE_STATUSES as readonly string[]).includes(status);

  const demo = isDemoMode();
  const live = useExecutionLive({ orgId, executionId, token });

  const execution = useQuery({
    queryKey: ["execution", orgId, executionId],
    queryFn: async () => {
      if (demo) await advanceDemoExecution(executionId);
      return api<Execution>(`/v1/organizations/${orgId}/executions/${executionId}`, { token });
    },
    refetchInterval: (q) => {
      const status = (q.state.data as Execution | undefined)?.status;
      if (demo) return status && isActiveStatus(status) ? 1100 : false;
      if (live.status === "live") return status && isActiveStatus(status) ? 15000 : false;
      return status && !isActiveStatus(status) ? false : 2000;
    },
  });
  const events = useQuery({
    queryKey: ["execution-events", orgId, executionId],
    queryFn: async () => {
      const fetched = await api<{ events: ExecutionEvent[] }>(
        `/v1/organizations/${orgId}/executions/${executionId}/events`,
        { token },
      );
      const previous = qc.getQueryData<{ events: ExecutionEvent[] }>([
        "execution-events",
        orgId,
        executionId,
      ]);
      return { events: mergeExecutionEvents(previous?.events ?? [], fetched.events) };
    },
    refetchInterval: () => {
      const status = execution.data?.status;
      if (demo) return !status || isActiveStatus(status) ? 1100 : 10000;
      if (live.status === "live") return status && isActiveStatus(status) ? 15000 : false;
      return status && !isActiveStatus(status) ? 10000 : 2000;
    },
  });
  const agents = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
  });
  const interrupt = useMutation({
    mutationFn: () =>
      api<Execution>(`/v1/organizations/${orgId}/executions/${executionId}/interrupt`, {
        method: "POST",
        token,
        body: JSON.stringify({ scope: "generation", reason: "user_interrupt" }),
      }),
    onSuccess: async () => {
      setInterruptMessage("Generation interrupted. Press Esc again to stop the task.");
      await qc.invalidateQueries({ queryKey: ["execution", orgId, executionId] });
      await qc.invalidateQueries({ queryKey: ["execution-events", orgId, executionId] });
      await qc.invalidateQueries({ queryKey: ["executions", orgId] });
    },
    onError: (err) => {
      setInterruptMessage(err instanceof Error ? err.message : "Could not interrupt generation.");
    },
  });
  const cancel = useMutation({
    mutationFn: () =>
      api<Execution>(`/v1/organizations/${orgId}/executions/${executionId}/cancel`, {
        method: "POST",
        token,
        body: JSON.stringify({}),
      }),
    onSuccess: async () => {
      setInterruptMessage("Task cancellation requested.");
      await qc.invalidateQueries({ queryKey: ["execution", orgId, executionId] });
      await qc.invalidateQueries({ queryKey: ["execution-events", orgId, executionId] });
      await qc.invalidateQueries({ queryKey: ["executions", orgId] });
    },
    onError: (err) => {
      setInterruptMessage(err instanceof Error ? err.message : "Could not cancel task.");
    },
  });

  const e = execution.data;
  const eventList = events.data?.events ?? [];
  const agentName =
    agents.data?.agents.find((a) => a.id === e?.agentId)?.name ?? e?.agentId ?? "...";
  const canCancel = !!e && isActiveStatus(e.status);

  useEffect(() => {
    return () => {
      if (interruptTimer.current) window.clearTimeout(interruptTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!canCancel) {
      setInterruptArmed(false);
      if (interruptTimer.current) window.clearTimeout(interruptTimer.current);
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable) {
          return;
        }
      }

      const now = Date.now();
      if (interruptArmed && now - lastEscAt.current <= INTERRUPT_WINDOW_MS) {
        event.preventDefault();
        lastEscAt.current = 0;
        setInterruptArmed(false);
        if (interruptTimer.current) window.clearTimeout(interruptTimer.current);
        if (cancel.isPending) return;
        setInterruptMessage("Stopping task...");
        cancel.mutate();
        return;
      }

      event.preventDefault();
      lastEscAt.current = now;
      setInterruptArmed(true);
      setInterruptMessage("Press Esc again to stop the task.");
      if (interruptTimer.current) window.clearTimeout(interruptTimer.current);
      interruptTimer.current = window.setTimeout(() => {
        setInterruptArmed(false);
        setInterruptMessage(null);
      }, INTERRUPT_WINDOW_MS);
      if (e?.status !== "waiting_for_user" && !interrupt.isPending) interrupt.mutate();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canCancel, cancel, interrupt, interruptArmed, e?.status]);
  const completed = eventList.find((ev) => ev.type === "execution.completed");
  const failed = eventList.find(
    (ev) => ev.type === "execution.failed" || ev.type === "execution.cancelled",
  );
  const finalOutput = asString(asRecord(completed?.payload).output);
  const modelRequest = eventList.find((ev) => ev.type === "model.requested");

  const toolCalls = useMemo(() => {
    const calls = new Map<string, ToolCall>();
    for (const ev of eventList) {
      if (ev.type !== "tool.started" && ev.type !== "tool.completed" && ev.type !== "tool.failed") {
        continue;
      }
      const payload = asRecord(ev.payload);
      const name = asString(payload.toolName) || asString(payload.tool);
      if (!name) continue;
      const id = asString(payload.toolCallId) || `${name}:${ev.occurredAt}`;
      const current = calls.get(id) ?? {
        id,
        name,
        status: "running" as const,
        startedAt: ev.occurredAt,
        args: payload.arguments !== undefined ? JSON.stringify(payload.arguments, null, 2) : "",
      };
      if (payload.arguments !== undefined) {
        current.args = JSON.stringify(payload.arguments, null, 2);
      }
      if (ev.type === "tool.completed") {
        current.status = "complete";
        current.finishedAt = ev.occurredAt;
        current.durationMs = asNumber(payload.durationMs) ?? undefined;
        current.result =
          typeof payload.output === "string"
            ? payload.output
            : JSON.stringify(payload.output ?? {}, null, 2);
      }
      if (ev.type === "tool.failed") {
        current.status = "failed";
        current.finishedAt = ev.occurredAt;
        current.durationMs = asNumber(payload.durationMs) ?? current.durationMs;
        current.result = asString(
          asRecord(payload.error).message,
          asString(payload.message, JSON.stringify(payload.error ?? payload)),
        );
      }
      calls.set(id, current);
    }
    return Array.from(calls.values());
  }, [eventList]);

  const generatedFiles = useMemo<GeneratedFile[]>(() => {
    const raw = asRecord(completed?.payload).files;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
      .map((item) => ({ path: asString(item.path), action: asString(item.action, "modified") }));
  }, [completed]);

  const chartData = useMemo(
    () =>
      eventList.flatMap((ev, index) => {
        if (ev.type !== "model.responded") return [];
        const usage = asRecord(asRecord(ev.payload).usage);
        const input = asNumber(usage.input_tokens);
        const output = asNumber(usage.output_tokens);
        if (input === null && output === null) return [];
        return [{ label: `#${index + 1}`, input: input ?? 0, output: output ?? 0 }];
      }),
    [eventList],
  );

  const totalTokens = chartData.reduce((sum, point) => sum + point.input + point.output, 0);

  function runAgain() {
    if (!e) return;
    saveDraft(e.task);
    const id = useDrafts.getState().drafts.find((d) => d.task.trim() === e.task.trim())?.id;
    nav(`/orgs/${orgId}/workspace${id ? `?draft=${encodeURIComponent(id)}` : ""}`);
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm text-muted">
            <Link
              to={`/orgs/${orgId}/executions`}
              className="flex items-center gap-1 hover:text-text"
            >
              <ArrowLeft size={14} /> History
            </Link>
            <span>/</span>
            <span className="font-mono text-xs">{executionId.slice(0, 8)}</span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
            {e?.task ?? "Loading execution..."}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted">
            <span className="flex items-center gap-1">
              <Cpu size={14} /> {agentName}
            </span>
            {e && (
              <span className="flex items-center gap-1">
                <Clock3 size={14} /> {formatDuration(e)}
              </span>
            )}
            {totalTokens > 0 && <span>{totalTokens.toLocaleString()} tokens</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!demo && (
            <Badge
              tone={
                live.status === "live" ? "good" : live.status === "reconnecting" ? "warn" : "muted"
              }
            >
              {live.status === "live"
                ? "Live"
                : live.status === "reconnecting"
                  ? "Reconnecting · REST fallback"
                  : "Connecting"}
            </Badge>
          )}
          {e && <Badge tone={tone(e.status)}>{e.status}</Badge>}
          <Button tone="ghost" onClick={runAgain} disabled={!e}>
            <RotateCcw size={14} />
            <span className="hidden sm:inline">Run again</span>
          </Button>
          {canCancel && (
            <div className="flex flex-col items-end gap-1">
              <Button tone="danger" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                <Square size={13} /> {cancel.isPending ? "Cancelling..." : "Stop task"}
              </Button>
              <span className="text-[11px] text-muted">
                {interruptArmed ? "Press Esc again to stop task" : "Esc twice: stop task"}
              </span>
            </div>
          )}
        </div>
      </div>

      {isDemoMode() && (
        <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-xs text-amber-100">
          Demo mode: activity advances locally so you can review the full workspace UI. Disable demo
          mode to run real executions.
        </div>
      )}
      {interruptMessage && (
        <div className="rounded-lg border border-line bg-panel2/40 px-4 py-3 text-xs text-muted">
          {interruptMessage}
        </div>
      )}

      {e && (
        <Panel className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <div className="text-xs text-muted">Agent</div>
            <div className="mt-1 text-sm font-medium">{agentName}</div>
          </div>
          <div>
            <div className="text-xs text-muted">Model</div>
            <div className="mt-1 text-sm font-medium">
              {asString(asRecord(modelRequest?.payload).model) || "selected automatically"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted">Created</div>
            <div className="mt-1 text-sm">{new Date(e.createdAt).toLocaleString()}</div>
          </div>
          <div>
            <div className="text-xs text-muted">Outcome</div>
            <div className="mt-1 text-sm">
              {e.failureCode ??
                e.cancellationReason ??
                (e.status === "completed" ? "Completed" : "In progress")}
            </div>
          </div>
        </Panel>
      )}

      <div className="grid gap-6 lg:grid-cols-[1.45fr_1fr]">
        <Panel className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Activity size={15} className="text-accent" /> Activity
            </div>
            <div className="text-xs text-muted">{eventList.length} events</div>
          </div>
          <div className={compactEvents ? "space-y-1" : "space-y-2"}>
            {eventList.map((ev, index) => (
              <details
                key={ev.eventId}
                className="group rounded-xl border border-line bg-bg/40 p-3"
                open={index === eventList.length - 1}
              >
                <summary className="cursor-pointer list-none">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-line bg-panel">
                        {eventIcon(ev.type)}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{eventLabel(ev.type)}</div>
                        <div className="text-xs text-muted">{asString(ev.source.component)}</div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-xs text-muted">
                      <span>{new Date(ev.occurredAt).toLocaleTimeString()}</span>
                      <ChevronIcon />
                    </div>
                  </div>
                </summary>
                <pre className="mt-3 overflow-auto rounded-lg border border-line bg-bg p-3 text-xs leading-5 text-muted">
                  {JSON.stringify(ev.payload, null, 2)}
                </pre>
              </details>
            ))}
            {eventList.length === 0 && (
              <Empty>No events yet. Activity appears when a worker accepts the execution.</Empty>
            )}
          </div>
        </Panel>

        <div className="space-y-6">
          <Panel className="p-5">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium">Final output</div>
              {completed && <Badge tone="good">Ready</Badge>}
            </div>
            {finalOutput ? (
              <div className="mt-3 whitespace-pre-wrap rounded-xl border border-line bg-bg p-4 text-sm leading-6 text-text/90">
                {finalOutput}
              </div>
            ) : (
              <div className="mt-3 rounded-xl border border-dashed border-line p-4 text-sm text-muted">
                {failed
                  ? asString(
                      asRecord(asRecord(failed.payload).error).message,
                      asString(
                        asRecord(failed.payload).message,
                        asString(
                          asRecord(failed.payload).reason,
                          "Execution did not produce output.",
                        ),
                      ),
                    )
                  : "Output will appear when the execution completes."}
              </div>
            )}
          </Panel>

          <Panel className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Wrench size={15} className="text-accent" /> Tool calls
              </div>
              <div className="text-xs text-muted">{toolCalls.length}</div>
            </div>
            <div className="space-y-2">
              {toolCalls.map((call) => (
                <div key={call.id} className="rounded-xl border border-line bg-bg/40 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm">{call.name}</span>
                    <Badge
                      tone={
                        call.status === "complete"
                          ? "good"
                          : call.status === "failed"
                            ? "bad"
                            : "warn"
                      }
                    >
                      {call.status}
                    </Badge>
                  </div>
                  <div className="mt-2 text-xs text-muted">
                    Started {new Date(call.startedAt).toLocaleTimeString()}
                    {call.durationMs !== undefined ? ` · ${call.durationMs}ms` : ""}
                  </div>
                  <details className="mt-2 text-xs text-muted">
                    <summary className="cursor-pointer">Arguments / result</summary>
                    <pre className="mt-2 overflow-auto rounded-md border border-line bg-bg p-2">
                      {call.args}
                      {call.args && call.result ? "\n\n" : ""}
                      {call.result ?? ""}
                    </pre>
                  </details>
                </div>
              ))}
              {toolCalls.length === 0 && <Empty>No tool calls reported.</Empty>}
            </div>
          </Panel>

          <Panel className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-medium">
                <FileCode2 size={15} className="text-accent" /> Generated files
              </div>
              <div className="text-xs text-muted">{generatedFiles.length}</div>
            </div>
            <div className="space-y-2">
              {generatedFiles.map((file) => (
                <div
                  key={file.path}
                  className="flex items-center justify-between gap-3 rounded-lg border border-line bg-bg/40 px-3 py-2 text-sm"
                >
                  <span className="truncate font-mono text-xs">{file.path}</span>
                  <Badge>{file.action}</Badge>
                </div>
              ))}
              {generatedFiles.length === 0 && <Empty>No generated files reported.</Empty>}
            </div>
          </Panel>

          {chartData.length > 0 && (
            <Panel className="p-5">
              <div className="mb-4 text-sm font-medium">Token usage</div>
              <div className="h-40">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                    <defs>
                      <linearGradient id="input" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#7dd3a7" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#7dd3a7" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="#263241" strokeDasharray="3 3" />
                    <XAxis dataKey="label" stroke="#9aa7b4" fontSize={10} />
                    <YAxis stroke="#9aa7b4" fontSize={10} />
                    <Tooltip
                      contentStyle={{
                        background: "#121821",
                        border: "1px solid #263241",
                        borderRadius: 8,
                        fontSize: 12,
                      }}
                    />
                    <Area type="monotone" dataKey="input" stroke="#7dd3a7" fill="url(#input)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function ChevronIcon() {
  return <span className="text-muted transition group-open:rotate-90">›</span>;
}
