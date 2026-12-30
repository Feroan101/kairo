import {
  ArrowRight,
  Bookmark,
  CheckCircle,
  CircleDashed,
  Clock,
  Prohibit,
  Trash,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import {
  keepPreviousData,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { advanceDemoExecution, isDemoMode } from "../../api/demo";
import type {
  Agent,
  Execution,
  ExecutionStatus,
  Job,
  ProviderConnection,
  ProviderModel,
  TaskRouteResult,
  Worker,
} from "../../api/types";
import { ExecutionStatusIcon, statusLabel } from "../../pages/ExecutionsPage";
import { useAuth } from "../../store/auth";
import { type Draft, useDrafts } from "../../store/drafts";
import { buttonClass, Select, TextArea } from "../ui";
import { RoutingTrace } from "./RoutingTrace";
import {
  DelayedSkeleton,
  EmptyNote,
  ErrorBlock,
  formatCount,
  formatRelativeTime,
  humanizeCode,
  ModelIdLink,
  MoreFooter,
  PartialErrorNote,
  plural,
  providerLabel,
  StatusWord,
  useElementWidth,
} from "./shared";
import { useUndoToast } from "./UndoToast";

export const ACTIVE_EXECUTION_STATUSES: readonly ExecutionStatus[] = [
  "queued",
  "analysing",
  "routing",
  "starting",
  "running",
  "waiting_for_tool",
  "waiting_for_user",
  "cancelling",
  "recovering",
];

const CANCELLABLE_STATUSES: readonly ExecutionStatus[] = [
  "queued",
  "analysing",
  "routing",
  "starting",
  "running",
  "waiting_for_tool",
  "waiting_for_user",
  "recovering",
];

interface WidgetProps {
  orgId: string;
}

function useDemoOverride(): string | null {
  const [searchParams] = useSearchParams();
  if (!import.meta.env.DEV || !isDemoMode()) return null;
  return searchParams.get("demoState");
}

function positiveCapacity(worker: Worker): number {
  const raw = worker.capabilities.maxConcurrentExecutions;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

export function DispatchWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [task, setTask] = useState("");
  const [agentOverride, setAgentOverride] = useState("");
  const [debouncedTask, setDebouncedTask] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const textareaId = `dispatch-task-${orgId}`;
  const { ref: containerRef, width } = useElementWidth<HTMLDivElement>(0);
  const traceBeside = width >= 696;
  const override = useDemoOverride();

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedTask(task.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [task]);

  useEffect(() => {
    if (!draftNotice) return;
    const timer = window.setTimeout(() => setDraftNotice(null), 3500);
    return () => window.clearTimeout(timer);
  }, [draftNotice]);

  const agentsQuery = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
    enabled: Boolean(token && orgId),
  });
  const workersQuery = useQuery({
    queryKey: ["workers", orgId],
    queryFn: () => api<{ workers: Worker[] }>(`/v1/organizations/${orgId}/workers`, { token }),
    enabled: Boolean(token && orgId),
  });
  const jobsQuery = useQuery({
    queryKey: ["jobs", orgId],
    queryFn: () => api<{ jobs: Job[] }>(`/v1/organizations/${orgId}/jobs`, { token }),
    enabled: Boolean(token && orgId),
  });

  const selectableAgents = useMemo(
    () => (agentsQuery.data?.agents ?? []).filter((a) => a.status !== "archived"),
    [agentsQuery.data?.agents],
  );

  const previewBody = useMemo(
    () => ({
      task: debouncedTask,
      ...(agentOverride ? { manual: { agentId: agentOverride } } : {}),
    }),
    [debouncedTask, agentOverride],
  );

  const previewEnabled =
    Boolean(token && orgId && debouncedTask.length >= 3) && override !== "loading";

  const routeQuery = useQuery({
    queryKey: ["task-route", orgId, previewBody],
    queryFn: () =>
      api<TaskRouteResult>(`/v1/organizations/${orgId}/task-route`, {
        method: "POST",
        token,
        body: JSON.stringify(previewBody),
      }),
    enabled: previewEnabled,
    placeholderData: keepPreviousData,
  });

  const runMutation = useMutation({
    mutationFn: async () => {
      const trimmed = task.trim();
      const manual = agentOverride ? { agentId: agentOverride } : undefined;
      const resolved = await api<TaskRouteResult>(`/v1/organizations/${orgId}/task-route`, {
        method: "POST",
        token,
        body: JSON.stringify({ task: trimmed, ...(manual ? { manual } : {}) }),
      });
      if (manual && !resolved.compatible) {
        throw new Error(resolved.warnings[0] ?? "The selected agent cannot run this task.");
      }
      const fallbackAgent = selectableAgents.find((a) => a.status === "active");
      const agentId = resolved.agent?.id ?? (manual ? agentOverride : fallbackAgent?.id);
      if (!agentId) {
        throw new Error(
          "No active agent is available to run this task. Activate or create an agent first.",
        );
      }
      const payload: Record<string, unknown> = {
        task: trimmed,
        agentId,
        correlationId: crypto.randomUUID(),
      };
      if (manual) payload.manual = manual;
      return api<Execution>(`/v1/organizations/${orgId}/executions`, {
        method: "POST",
        token,
        body: JSON.stringify(payload),
      });
    },
    onSuccess: async (created) => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ["executions", orgId] });
      await queryClient.invalidateQueries({ queryKey: ["jobs", orgId] });
      navigate(`/orgs/${orgId}/executions/${created.id}`);
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : "Could not start task — try again.");
    },
  });

  function handleRun() {
    const trimmed = task.trim();
    if (!trimmed) {
      setActionError(
        "Describe a task first — nothing was started. Add at least a short instruction.",
      );
      document.getElementById(textareaId)?.focus();
      return;
    }
    setActionError(null);
    runMutation.mutate();
  }

  function handleSaveDraft() {
    const trimmed = task.trim();
    if (!trimmed) return;
    useDrafts.getState().save(trimmed);
    setDraftNotice("Draft saved in this browser.");
  }

  const composer = (
    <div className="min-w-0 space-y-2">
      <TextArea
        id={textareaId}
        value={task}
        maxLength={10000}
        rows={3}
        onChange={(e) => {
          setTask(e.target.value);
          if (actionError) setActionError(null);
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !runMutation.isPending) {
            e.preventDefault();
            handleRun();
          }
        }}
        placeholder="Describe what you want done, for example: review open PRs and summarize failing checks"
        aria-label="Task description"
        aria-invalid={actionError ? true : undefined}
        className="min-h-[76px] resize-none py-2 leading-snug"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleRun}
          disabled={runMutation.isPending}
          className={buttonClass("primary", "min-h-9 text-xs")}
        >
          <ArrowRight size={14} aria-hidden="true" />
          {runMutation.isPending ? "Starting…" : "Run task"}
        </button>
        <button
          type="button"
          onClick={handleSaveDraft}
          disabled={!task.trim()}
          className={buttonClass("secondary", "min-h-9 text-xs")}
        >
          <Bookmark size={14} aria-hidden="true" />
          Save draft
        </button>
        {task.length > 8000 && (
          <span className="ml-auto text-xs text-text2 tabular-nums">
            {formatCount(task.length)} / 10,000
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-text2">
        <span className="shrink-0">Agent:</span>
        <Select
          aria-label="Agent selection override"
          value={agentOverride}
          onChange={(e) => setAgentOverride(e.target.value)}
          className="w-auto min-w-0 max-w-full py-1 text-xs"
        >
          <option value="">Automatic (best match)</option>
          {selectableAgents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.status !== "active" ? ` (${a.status})` : ""}
            </option>
          ))}
        </Select>
      </div>
      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-sm border border-bad-border bg-bad-bg px-2.5 py-1.5 text-xs text-bad-ink"
        >
          <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span className="break-words">{actionError}</span>
        </div>
      )}
      {draftNotice && (
        <p role="status" className="text-xs font-medium text-good-ink">
          {draftNotice}
        </p>
      )}
    </div>
  );

  const trace = (
    <RoutingTrace
      orgId={orgId}
      route={override === "empty" ? undefined : routeQuery.data}
      loading={override === "loading" || (routeQuery.isPending && previewEnabled)}
      error={
        override === "error"
          ? "Preview unavailable"
          : routeQuery.isError && previewEnabled
            ? "Preview failed"
            : null
      }
      onRetry={() => void routeQuery.refetch()}
      taskText={task}
      workers={override === "empty" || override === "error" ? [] : workersQuery.data?.workers}
      jobs={override === "empty" || override === "error" ? [] : jobsQuery.data?.jobs}
    />
  );

  return (
    <div ref={containerRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
      {traceBeside ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-start gap-3">
          {composer}
          <div className="min-w-0 space-y-2">
            <p className="text-xs font-medium text-text2">Route preview</p>
            {trace}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {composer}
          <div className="space-y-2 border-t border-line pt-3">
            <p className="text-xs font-medium text-text2">Route preview</p>
            {trace}
          </div>
        </div>
      )}
    </div>
  );
}

export function ActiveWorkWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const queryClient = useQueryClient();
  const [armedId, setArmedId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const override = useDemoOverride();

  const executionsQuery = useQuery({
    queryKey: ["executions", orgId],
    queryFn: async () => {
      if (isDemoMode()) {
        const first = await api<{ executions: Execution[] }>(
          `/v1/organizations/${orgId}/executions`,
          { token },
        );
        const toAdvance = first.executions
          .filter(
            (e) =>
              ACTIVE_EXECUTION_STATUSES.includes(e.status) &&
              e.status !== "waiting_for_user" &&
              e.status !== "cancelling",
          )
          .slice(0, 3);
        for (const item of toAdvance) await advanceDemoExecution(item.id);
      }
      return api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token });
    },
    enabled: Boolean(token && orgId),
    refetchInterval: 5000,
  });

  const agentsQuery = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
    enabled: Boolean(token && orgId),
  });

  const cancelMutation = useMutation({
    mutationFn: (executionId: string) =>
      api<Execution>(`/v1/organizations/${orgId}/executions/${executionId}/cancel`, {
        method: "POST",
        token,
        body: JSON.stringify({}),
      }),
    onSuccess: async () => {
      setArmedId(null);
      setCancelError(null);
      await queryClient.invalidateQueries({ queryKey: ["executions", orgId] });
      await queryClient.invalidateQueries({ queryKey: ["jobs", orgId] });
    },
    onError: (err) => {
      setArmedId(null);
      setCancelError(err instanceof Error ? err.message : "Could not cancel task.");
    },
  });

  useEffect(() => {
    if (!armedId) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setArmedId(null);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [armedId]);

  const all =
    override === "empty" || override === "error" ? [] : (executionsQuery.data?.executions ?? []);
  const agents = agentsQuery.data?.agents ?? [];
  const agentNames = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);

  const active = all.filter((e) => ACTIVE_EXECUTION_STATUSES.includes(e.status));
  const queued = all.filter((e) => e.status === "queued");
  const activeIds = new Set(active.map((e) => e.id));
  const rest = all
    .filter((e) => !activeIds.has(e.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const rows = [...active, ...rest].slice(0, 7);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line px-3 py-2 text-xs text-text2">
        <Link
          to={`/orgs/${orgId}/executions?status=active`}
          className="font-medium text-text underline decoration-control-border underline-offset-2 hover:text-accent-ink"
        >
          {plural(active.length, "active task")}
        </Link>
        {" · "}
        <Link
          to={`/orgs/${orgId}/executions?status=queued`}
          className="hover:text-text hover:underline"
        >
          {plural(queued.length, "queued task")}
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {(executionsQuery.isError && executionsQuery.data) || cancelError ? (
          <div className="space-y-2 px-3 pt-2">
            {cancelError && <PartialErrorNote message={cancelError} onRetry={undefined} />}
            {executionsQuery.isError && executionsQuery.data && (
              <PartialErrorNote
                message="Live refresh failed — showing the last loaded task list."
                onRetry={() => void executionsQuery.refetch()}
                retrying={executionsQuery.isFetching}
              />
            )}
          </div>
        ) : null}

        {override === "loading" || (executionsQuery.isPending && !override) ? (
          <div className="p-3">
            <DelayedSkeleton label="Loading active work" lines={4} />
          </div>
        ) : override === "error" || (executionsQuery.isError && !executionsQuery.data) ? (
          <div className="p-3">
            <ErrorBlock
              message="Could not load active tasks from Kairo."
              onRetry={() => void executionsQuery.refetch()}
              retrying={executionsQuery.isFetching}
            />
          </div>
        ) : rows.length === 0 ? (
          <div className="p-3">
            <EmptyNote actionTo={`/orgs/${orgId}/new`} actionLabel="Write a task">
              No tasks have run in this workspace yet.
            </EmptyNote>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((execution) => {
              const canCancel = CANCELLABLE_STATUSES.includes(execution.status);
              const armed = armedId === execution.id;
              return (
                <li
                  key={execution.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="min-w-0 flex-1 basis-40">
                    <Link
                      to={`/orgs/${orgId}/executions/${execution.id}`}
                      dir="auto"
                      className="block break-words text-xs font-medium text-text hover:text-accent-ink hover:underline"
                    >
                      {execution.task}
                    </Link>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text2">
                      <span className="inline-flex items-center gap-1">
                        <ExecutionStatusIcon status={execution.status} />
                        <span>{statusLabel(execution.status)}</span>
                      </span>
                      <span dir="auto" className="break-words">
                        {agentNames.get(execution.agentId) ?? "Automatic routing"}
                      </span>
                    </div>
                  </div>
                  {canCancel && (
                    <div className="shrink-0">
                      {armed ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={cancelMutation.isPending}
                            onClick={() => cancelMutation.mutate(execution.id)}
                            className={buttonClass("danger", "min-h-7 px-2 text-xs")}
                          >
                            {cancelMutation.isPending ? "Cancelling…" : "Confirm cancel"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setArmedId(null)}
                            className="min-h-7 rounded-sm px-2 text-xs text-text2 hover:text-text"
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setCancelError(null);
                            setArmedId(execution.id);
                          }}
                          aria-label={`Cancel task: ${execution.task.slice(0, 40)}`}
                          className="min-h-7 rounded-sm border border-control-border bg-surface px-2 text-xs text-text2 hover:text-text"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <MoreFooter
        shown={rows.length}
        total={all.length}
        to={`/orgs/${orgId}/executions`}
        noun="task"
      />
    </div>
  );
}

export function AttentionWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const override = useDemoOverride();
  const enabled = Boolean(token && orgId);

  const executionsQuery = useQuery({
    queryKey: ["executions", orgId],
    queryFn: () =>
      api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token }),
    enabled,
  });
  const jobsQuery = useQuery({
    queryKey: ["jobs", orgId],
    queryFn: () => api<{ jobs: Job[] }>(`/v1/organizations/${orgId}/jobs`, { token }),
    enabled,
  });
  const providersQuery = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
    enabled,
  });
  const workersQuery = useQuery({
    queryKey: ["workers", orgId],
    queryFn: () => api<{ workers: Worker[] }>(`/v1/organizations/${orgId}/workers`, { token }),
    enabled,
  });

  const queries = [executionsQuery, jobsQuery, providersQuery, workersQuery];
  const allPending = queries.every((q) => q.isPending);
  const allFailed = queries.every((q) => q.isError);

  const emptyData = override === "empty" || override === "error";
  const executions = emptyData ? [] : (executionsQuery.data?.executions ?? []);
  const jobs = emptyData ? [] : (jobsQuery.data?.jobs ?? []);
  const providers = emptyData ? [] : (providersQuery.data?.connections ?? []);
  const workers = emptyData ? [] : (workersQuery.data?.workers ?? []);

  const items: Array<{ key: string; to: string; title: string; detail: string; bad: boolean }> = [];

  const failedExecutions = executions.filter((e) => e.status === "failed");
  const failedExecutionIds = new Set(failedExecutions.map((e) => e.id));
  for (const e of failedExecutions) {
    items.push({
      key: `exec-${e.id}`,
      to: `/orgs/${orgId}/executions/${e.id}`,
      title: e.task,
      detail: `Task failed${e.failureCode ? ` · ${humanizeCode(e.failureCode)}` : ""}`,
      bad: true,
    });
  }
  for (const job of jobs.filter(
    (j) => j.status === "failed" && !failedExecutionIds.has(j.executionId),
  )) {
    items.push({
      key: `job-${job.id}`,
      to: `/orgs/${orgId}/executions/${job.executionId}`,
      title: `Job ${job.id.slice(0, 8)} failed`,
      detail: `Attempt ${formatCount(job.attempt)} of ${formatCount(job.maxAttempts)}${job.failureCode ? ` · ${humanizeCode(job.failureCode)}` : ""}`,
      bad: true,
    });
  }
  for (const c of providers) {
    const invalid = c.validationStatus === "invalid";
    const disabled = c.status === "disabled";
    if (!invalid && !disabled) continue;
    items.push({
      key: `provider-${c.id}`,
      to: `/orgs/${orgId}/providers`,
      title: c.name,
      detail: invalid
        ? `${providerLabel(c.type)} · ${humanizeCode(c.validationCode, "Provider key rejected")}${disabled ? " · Disabled" : ""}`
        : `${providerLabel(c.type)} · Provider disabled`,
      bad: invalid,
    });
  }
  for (const w of workers) {
    if (w.status !== "offline" && w.status !== "disabled" && w.health !== "degraded") continue;
    items.push({
      key: `worker-${w.id}`,
      to: `/orgs/${orgId}/workers`,
      title: w.name,
      detail:
        w.status === "offline"
          ? "Worker offline"
          : w.status === "disabled"
            ? "Worker disabled"
            : "Worker health degraded",
      bad: false,
    });
  }

  const partialErrors: Array<{
    key: string;
    label: string;
    onRetry: () => void;
    retrying: boolean;
  }> = [];
  if (executionsQuery.isError || override === "error") {
    partialErrors.push({
      key: "exec",
      label: "Could not check failed tasks.",
      onRetry: () => void executionsQuery.refetch(),
      retrying: executionsQuery.isFetching,
    });
  }
  if (jobsQuery.isError || override === "error") {
    partialErrors.push({
      key: "jobs",
      label: "Could not check failed jobs.",
      onRetry: () => void jobsQuery.refetch(),
      retrying: jobsQuery.isFetching,
    });
  }
  if (providersQuery.isError || override === "error") {
    partialErrors.push({
      key: "prov",
      label: "Could not check provider status.",
      onRetry: () => void providersQuery.refetch(),
      retrying: providersQuery.isFetching,
    });
  }
  if (workersQuery.isError || override === "error") {
    partialErrors.push({
      key: "work",
      label: "Could not check worker health.",
      onRetry: () => void workersQuery.refetch(),
      retrying: workersQuery.isFetching,
    });
  }

  const shown = override === "error" ? [] : items.slice(0, 6);
  const healthy = items.length === 0 && partialErrors.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line px-3 py-2 text-xs">
        {healthy ? (
          <StatusWord
            label="Nothing needs attention"
            icon={CheckCircle}
            className="text-good-ink"
            weight="fill"
          />
        ) : items.length > 0 && override !== "error" ? (
          <StatusWord
            label={`${plural(items.length, "item")} to review`}
            icon={WarningCircle}
            className="text-warn-ink"
          />
        ) : (
          <span className="text-text2">Attention check incomplete</span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {partialErrors.length > 0 && (
          <div className="space-y-1.5 px-3 pt-2">
            {partialErrors.map((err) => (
              <PartialErrorNote
                key={err.key}
                message={err.label}
                onRetry={err.onRetry}
                retrying={err.retrying}
              />
            ))}
          </div>
        )}
        {override === "loading" || (allPending && !override) ? (
          <div className="p-3">
            <DelayedSkeleton label="Checking attention items" lines={3} />
          </div>
        ) : override === "error" || (allFailed && !override) ? (
          <div className="p-3">
            <ErrorBlock
              message="Could not check failed tasks, providers, or workers."
              onRetry={() => {
                for (const q of queries) void q.refetch();
              }}
            />
          </div>
        ) : shown.length === 0 ? (
          <div className="p-3">
            <p className="text-xs text-text2">
              Checked {plural(executions.length, "task")}, {plural(providers.length, "provider")},
              and {plural(workers.length, "worker")}.
            </p>
            <Link
              to={`/orgs/${orgId}/executions`}
              className="mt-2 inline-block text-xs font-medium text-text underline underline-offset-2 hover:text-accent-ink"
            >
              View task history
            </Link>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((item) => (
              <li key={item.key}>
                <Link
                  to={item.to}
                  className="flex items-start gap-2 px-3 py-2 transition-colors hover:bg-surface2"
                >
                  {item.bad ? (
                    <XCircle
                      size={14}
                      weight="fill"
                      className="mt-0.5 shrink-0 text-bad-ink"
                      aria-hidden="true"
                    />
                  ) : (
                    <WarningCircle
                      size={14}
                      className="mt-0.5 shrink-0 text-warn-ink"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span dir="auto" className="block break-words text-xs font-medium text-text">
                      {item.title}
                    </span>
                    <span className="mt-0.5 block break-words text-xs text-text2">
                      {item.detail}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <MoreFooter
        shown={shown.length}
        total={items.length}
        to={`/orgs/${orgId}/executions?status=failed`}
        noun="item"
      />
    </div>
  );
}

export function CapacityWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const override = useDemoOverride();
  const enabled = Boolean(token && orgId);

  const workersQuery = useQuery({
    queryKey: ["workers", orgId],
    queryFn: () => api<{ workers: Worker[] }>(`/v1/organizations/${orgId}/workers`, { token }),
    enabled,
  });
  const jobsQuery = useQuery({
    queryKey: ["jobs", orgId],
    queryFn: () => api<{ jobs: Job[] }>(`/v1/organizations/${orgId}/jobs`, { token }),
    enabled,
  });

  const workers =
    override === "empty" || override === "error" ? [] : (workersQuery.data?.workers ?? []);
  const jobs = override === "empty" || override === "error" ? [] : jobsQuery.data?.jobs;
  const online = workers.filter((w) => w.status === "online");
  const queuedJobs = jobs ? jobs.filter((j) => j.status === "queued").length : null;

  const knownCapacityWorkers = online.filter((w) => positiveCapacity(w) > 0);
  const knownSlots = knownCapacityWorkers.reduce((sum, w) => sum + positiveCapacity(w), 0);
  const knownBusy = knownCapacityWorkers.reduce(
    (sum, w) => sum + Math.min(positiveCapacity(w), Math.max(0, w.activeExecutions)),
    0,
  );
  const busyRatio = knownSlots > 0 ? Math.min(1, Math.max(0, knownBusy / knownSlots)) : 0;

  const shownWorkers = workers.slice(0, 4);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-line px-3 py-2 text-xs text-text2">
        <p>
          <Link
            to={`/orgs/${orgId}/workers`}
            className="font-medium text-text underline decoration-control-border underline-offset-2 hover:text-accent-ink"
          >
            {plural(online.length, "worker")} online
          </Link>
          {queuedJobs !== null && (
            <>
              {" · "}
              <Link
                to={`/orgs/${orgId}/executions?status=queued`}
                className="hover:text-text hover:underline"
              >
                {plural(queuedJobs, "job")} in queue
              </Link>
            </>
          )}
          {knownSlots > 0 &&
            ` · ${formatCount(knownBusy)} of ${formatCount(knownSlots)} known slots busy`}
        </p>
        {knownSlots > 0 && (
          <div
            role="progressbar"
            aria-label="Known worker slots in use"
            aria-valuemin={0}
            aria-valuemax={knownSlots}
            aria-valuenow={Math.min(knownBusy, knownSlots)}
            className="h-1.5 w-full overflow-hidden rounded-sm bg-surface2"
          >
            <div
              className={`h-full rounded-sm ${busyRatio >= 0.9 ? "bg-warn-ink" : "bg-good-ink"}`}
              style={{ width: `${busyRatio * 100}%` }}
            />
          </div>
        )}
        {workers.length > 0 && online.length === 0 && (
          <p className="flex items-start gap-1 text-xs font-medium text-warn-ink">
            <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>No workers online — new tasks will queue until one reconnects.</span>
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {jobsQuery.isError && (
          <div className="px-3 pt-2">
            <PartialErrorNote
              message="Queue depth could not be loaded."
              onRetry={() => void jobsQuery.refetch()}
              retrying={jobsQuery.isFetching}
            />
          </div>
        )}
        {override === "loading" || (workersQuery.isPending && !override) ? (
          <div className="p-3">
            <DelayedSkeleton label="Loading worker capacity" lines={3} />
          </div>
        ) : override === "error" || (workersQuery.isError && !workersQuery.data) ? (
          <div className="p-3">
            <ErrorBlock
              message="Could not load worker status."
              onRetry={() => void workersQuery.refetch()}
              retrying={workersQuery.isFetching}
            />
          </div>
        ) : workers.length === 0 ? (
          <div className="p-3">
            <EmptyNote actionTo={`/orgs/${orgId}/workers`} actionLabel="Connect a worker">
              No workers are registered yet. Jobs stay queued until a worker connects.
            </EmptyNote>
          </div>
        ) : (
          <>
            {online.length === 0 && (
              <div className="px-3 pt-2.5">
                <Link
                  to={`/orgs/${orgId}/workers`}
                  className={buttonClass("secondary", "min-h-8 text-xs")}
                >
                  Connect or reconnect a worker
                </Link>
              </div>
            )}
            <ul className="divide-y divide-line">
              {shownWorkers.map((w) => {
                const max = positiveCapacity(w);
                const ratio = max > 0 ? Math.min(1, Math.max(0, w.activeExecutions / max)) : 0;
                const status =
                  w.status === "online"
                    ? w.health === "degraded"
                      ? { label: "Degraded", icon: WarningCircle, className: "text-warn-ink" }
                      : { label: "Online", icon: CheckCircle, className: "text-good-ink" }
                    : w.status === "offline"
                      ? { label: "Offline", icon: WarningCircle, className: "text-warn-ink" }
                      : w.status === "disabled"
                        ? { label: "Disabled", icon: Prohibit, className: "text-text2" }
                        : { label: "Pending", icon: Clock, className: "text-text2" };
                return (
                  <li key={w.id} className="px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        dir="auto"
                        className="min-w-0 break-words text-xs font-medium text-text"
                      >
                        {w.name}
                      </span>
                      <StatusWord
                        label={status.label}
                        icon={status.icon}
                        className={status.className}
                      />
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-xs text-text2">
                      <span className="tabular-nums">
                        {formatCount(Math.max(0, w.activeExecutions))}
                        {max > 0 ? ` of ${formatCount(max)} slots in use` : " active tasks"}
                      </span>
                      {max > 0 && (
                        <div
                          role="progressbar"
                          aria-label={`Capacity used by ${w.name}`}
                          aria-valuemin={0}
                          aria-valuemax={max}
                          aria-valuenow={Math.min(max, Math.max(0, w.activeExecutions))}
                          className="h-1.5 w-20 shrink-0 overflow-hidden rounded-sm bg-surface2"
                        >
                          <div
                            className={`h-full rounded-sm ${ratio >= 0.9 ? "bg-warn-ink" : "bg-good-ink"}`}
                            style={{ width: `${ratio * 100}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
      <MoreFooter
        shown={shownWorkers.length}
        total={workers.length}
        to={`/orgs/${orgId}/workers`}
        noun="worker"
      />
    </div>
  );
}

export function AgentsWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const override = useDemoOverride();
  const agentsQuery = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
    enabled: Boolean(token && orgId),
  });

  const agents = useMemo(() => {
    const list =
      override === "empty" || override === "error" ? [] : (agentsQuery.data?.agents ?? []);
    return list.filter((a) => a.status !== "archived");
  }, [agentsQuery.data?.agents, override]);

  const active = agents.filter((a) => a.status === "active");
  const paused = agents.filter((a) => a.status === "paused");
  const shown = agents.slice(0, 6);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line px-3 py-2 text-xs text-text2">
        <Link
          to={`/orgs/${orgId}/agents`}
          className="font-medium text-text underline decoration-control-border underline-offset-2 hover:text-accent-ink"
        >
          {plural(active.length, "active agent")}
        </Link>
        {paused.length > 0 && ` · ${plural(paused.length, "paused agent")}`}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {override === "loading" || (agentsQuery.isPending && !override) ? (
          <div className="p-3">
            <DelayedSkeleton label="Loading agents" lines={3} />
          </div>
        ) : override === "error" || (agentsQuery.isError && !agentsQuery.data) ? (
          <div className="p-3">
            <ErrorBlock
              message="Could not load agents."
              onRetry={() => void agentsQuery.refetch()}
              retrying={agentsQuery.isFetching}
            />
          </div>
        ) : agents.length === 0 ? (
          <div className="p-3">
            <EmptyNote actionTo={`/orgs/${orgId}/agents`} actionLabel="Create an agent">
              No active or paused agents yet.
            </EmptyNote>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((agent) => (
              <li key={agent.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/orgs/${orgId}/agents/${agent.id}`}
                    dir="auto"
                    className="block break-words text-xs font-medium text-text hover:text-accent-ink hover:underline"
                  >
                    {agent.name}
                  </Link>
                  <div className="mt-0.5">
                    {agent.status === "active" ? (
                      <StatusWord
                        label="Active"
                        icon={CheckCircle}
                        className="text-good-ink"
                        weight="fill"
                      />
                    ) : (
                      <StatusWord label="Paused" icon={Prohibit} className="text-text2" />
                    )}
                  </div>
                </div>
                {agent.status === "active" && (
                  <Link
                    to={`/orgs/${orgId}/new?agent=${encodeURIComponent(agent.id)}`}
                    aria-label={`Run ${agent.name}`}
                    className="min-h-7 shrink-0 rounded-sm border border-control-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface2"
                  >
                    Run
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <MoreFooter
        shown={shown.length}
        total={agents.length}
        to={`/orgs/${orgId}/agents`}
        noun="agent"
      />
    </div>
  );
}

export function ProvidersWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const override = useDemoOverride();
  const providersQuery = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
    enabled: Boolean(token && orgId),
  });

  const providers =
    override === "empty" || override === "error" ? [] : (providersQuery.data?.connections ?? []);
  const readyCount = providers.filter(
    (c) => c.status === "active" && c.validationStatus === "valid",
  ).length;
  const shown = providers.slice(0, 6);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs text-text2">
        <span>
          {plural(readyCount, "provider")} ready of {formatCount(providers.length)}
        </span>
        <Link
          to={`/orgs/${orgId}/providers`}
          className="font-medium text-text underline decoration-control-border underline-offset-2 hover:text-accent-ink"
        >
          Manage
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {override === "loading" || (providersQuery.isPending && !override) ? (
          <div className="p-3">
            <DelayedSkeleton label="Loading providers" lines={3} />
          </div>
        ) : override === "error" || (providersQuery.isError && !providersQuery.data) ? (
          <div className="p-3">
            <ErrorBlock
              message="Could not load model providers."
              onRetry={() => void providersQuery.refetch()}
              retrying={providersQuery.isFetching}
            />
          </div>
        ) : providers.length === 0 ? (
          <div className="p-3">
            <EmptyNote actionTo={`/orgs/${orgId}/providers`} actionLabel="Add a provider">
              Connect a model provider to route tasks to its models.
            </EmptyNote>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((c) => {
              const status = c
                ? c.status === "disabled"
                  ? { label: "Disabled", icon: Prohibit, className: "text-text2" }
                  : c.validationStatus === "invalid"
                    ? { label: "Key invalid", icon: WarningCircle, className: "text-bad-ink" }
                    : c.validationStatus === "valid"
                      ? { label: "Ready", icon: CheckCircle, className: "text-good-ink" }
                      : { label: "Not tested", icon: CircleDashed, className: "text-text2" }
                : { label: "Unknown", icon: CircleDashed, className: "text-text2" };
              const checkedAgo = formatRelativeTime(c.lastValidatedAt);
              return (
                <li key={c.id} className="px-3 py-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p dir="auto" className="break-words text-xs font-medium text-text">
                        {c.name}
                      </p>
                      <p className="text-xs text-text2">{providerLabel(c.type)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StatusWord
                        label={status.label}
                        icon={status.icon}
                        className={status.className}
                      />
                      <Link
                        to={`/orgs/${orgId}/providers`}
                        aria-label={`Manage ${c.name}`}
                        className="min-h-7 inline-flex items-center rounded-sm border border-control-border bg-surface px-2 text-xs text-text hover:bg-surface2"
                      >
                        Manage
                      </Link>
                    </div>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-text2">
                    <span className="tabular-nums">{plural(c.discoveredModelCount, "model")}</span>
                    {checkedAgo && <span>· Checked {checkedAgo.toLowerCase()}</span>}
                  </div>
                  {c.validationStatus === "invalid" && (
                    <p className="mt-0.5 break-words text-xs text-bad-ink">
                      {humanizeCode(c.validationCode, "Provider key validation failed")}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <MoreFooter
        shown={shown.length}
        total={providers.length}
        to={`/orgs/${orgId}/providers`}
        noun="provider"
      />
    </div>
  );
}

export function DraftsWidget({ orgId }: WidgetProps) {
  const allDrafts = useDrafts((s) => s.drafts);
  const removeDraft = useDrafts((s) => s.remove);
  const restoreDraft = useDrafts((s) => s.restore);
  const { notify } = useUndoToast();

  const drafts = allDrafts.filter(
    (d) => d && typeof d.id === "string" && typeof d.task === "string",
  );
  const shown = drafts.slice(0, 5);

  function handleDelete(draft: Draft) {
    removeDraft(draft.id);
    const label = draft.title.length > 36 ? `${draft.title.slice(0, 35)}…` : draft.title;
    notify(`Deleted draft "${label}"`, () => restoreDraft(draft));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line bg-surface2 px-3 py-1.5 text-xs text-text2">
        Saved only in this browser ({formatCount(drafts.length)}{" "}
        {drafts.length === 1 ? "draft" : "drafts"}).
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {drafts.length === 0 ? (
          <div className="p-3">
            <EmptyNote actionTo={`/orgs/${orgId}/new`} actionLabel="Write a task">
              No saved drafts. Use Save draft in Task dispatch to keep an idea here.
            </EmptyNote>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((draft) => {
              const updated = formatRelativeTime(draft.updatedAt);
              const title = draft.title || draft.task.slice(0, 60);
              return (
                <li key={draft.id} className="flex items-start justify-between gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <Link
                      to={`/orgs/${orgId}/new?draft=${encodeURIComponent(draft.id)}`}
                      dir="auto"
                      className="block break-words text-xs font-medium text-text hover:text-accent-ink hover:underline"
                    >
                      {title}
                    </Link>
                    {updated && <p className="mt-0.5 text-xs text-text2">{updated}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(draft)}
                    aria-label={`Delete draft ${title}`}
                    className="icon-btn inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-bad-ink"
                  >
                    <Trash size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <MoreFooter
        shown={shown.length}
        total={drafts.length}
        to={`/orgs/${orgId}/drafts`}
        noun="draft"
      />
    </div>
  );
}

export function ModelsWidget({ orgId }: WidgetProps) {
  const token = useAuth((s) => s.token);
  const override = useDemoOverride();
  const enabled = Boolean(token && orgId);

  const providersQuery = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
    enabled,
  });

  const connections = useMemo(
    () =>
      override === "empty" || override === "error" ? [] : (providersQuery.data?.connections ?? []),
    [override, providersQuery.data?.connections],
  );

  const modelQueries = useQueries({
    queries: connections.map((c) => ({
      queryKey: ["provider-models", orgId, c.id],
      queryFn: () =>
        api<{ models: ProviderModel[] }>(`/v1/organizations/${orgId}/providers/${c.id}/models`, {
          token,
        }),
      enabled: Boolean(token && orgId && c.id),
      staleTime: 30_000,
    })),
  });

  const rows: Array<{
    key: string;
    model: ProviderModel;
    connection: ProviderConnection;
  }> = [];
  connections.forEach((connection, index) => {
    const result = modelQueries[index];
    for (const model of result?.data?.models ?? []) {
      rows.push({ key: `${connection.id}:${model.id}`, model, connection });
    }
  });
  rows.sort((a, b) => Number(b.model.available) - Number(a.model.available));
  const shown = rows.slice(0, 7);

  const failedConnections = connections.filter((_, idx) => modelQueries[idx]?.isError);
  const allModelsPending =
    connections.length > 0 &&
    modelQueries.length === connections.length &&
    modelQueries.every((q) => q.isPending);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs text-text2">
        <span>{plural(rows.length, "discovered model")}</span>
        <Link
          to={`/orgs/${orgId}/providers`}
          className="font-medium text-text underline decoration-control-border underline-offset-2 hover:text-accent-ink"
        >
          Providers
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {override !== "error" && providersQuery.isError && (
          <div className="px-3 pt-2">
            <PartialErrorNote
              message="Could not load provider connections for models."
              onRetry={() => void providersQuery.refetch()}
              retrying={providersQuery.isFetching}
            />
          </div>
        )}
        {failedConnections.length > 0 && (
          <div className="px-3 pt-2">
            <PartialErrorNote
              message={`Could not load models for ${plural(failedConnections.length, "provider connection")}.`}
              onRetry={() => {
                for (const q of modelQueries) {
                  if (q.isError) void q.refetch();
                }
              }}
            />
          </div>
        )}
        {override === "loading" ||
        (providersQuery.isPending && !override) ||
        (allModelsPending && !override) ? (
          <div className="p-3">
            <DelayedSkeleton label="Loading models" lines={4} />
          </div>
        ) : override === "error" ? (
          <div className="p-3">
            <ErrorBlock
              message="Could not load discovered models."
              onRetry={() => {
                void providersQuery.refetch();
                for (const q of modelQueries) void q.refetch();
              }}
              retrying={providersQuery.isFetching}
            />
          </div>
        ) : shown.length === 0 ? (
          <div className="p-3">
            {connections.length === 0 ? (
              <EmptyNote actionTo={`/orgs/${orgId}/providers`} actionLabel="Add a provider">
                Connect a model provider to see its discovered models here.
              </EmptyNote>
            ) : (
              <EmptyNote actionTo={`/orgs/${orgId}/providers`} actionLabel="Open providers">
                No discovered models yet. Run discovery on a provider connection to populate this
                list.
              </EmptyNote>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map(({ key, model, connection }) => {
              const caps: string[] = [];
              if (model.capabilities?.toolCalls === true) caps.push("Tools");
              if (model.capabilities?.streaming === true) caps.push("Streaming");
              if (model.capabilities?.structuredOutput === true) caps.push("Structured");
              return (
                <li key={key} className="space-y-1 px-3 py-2">
                  <ModelIdLink
                    model={model.modelId}
                    to={`/orgs/${orgId}/providers?tab=models&model=${encodeURIComponent(model.modelId)}`}
                    max={34}
                  />
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-text2">
                    <span className="break-words">{connection.name}</span>
                    {!model.available && <span>· Unavailable</span>}
                    {caps.map((label) => (
                      <span
                        key={label}
                        className="rounded-sm border border-line bg-surface2 px-1.5 py-0.5 text-xs text-text2"
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <MoreFooter
        shown={shown.length}
        total={rows.length}
        to={`/orgs/${orgId}/providers`}
        noun="model"
      />
    </div>
  );
}
