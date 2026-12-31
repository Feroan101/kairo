import type { Icon } from "@phosphor-icons/react";
import {
  ArrowUpRight,
  CheckCircle,
  Clock,
  MagnifyingGlass,
  Prohibit,
  Spinner,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { Agent, Execution, ExecutionStatus } from "../api/types";
import { Empty, Input, Panel, Select } from "../components/ui";
import { useAuth } from "../store/auth";

const ACTIVE_STATUSES: ExecutionStatus[] = [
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

const STATUS_META: Record<ExecutionStatus, { label: string; icon: Icon; className: string }> = {
  queued: { label: "Queued", icon: Clock, className: "text-text2" },
  analysing: { label: "Analysing", icon: Spinner, className: "text-info-ink" },
  routing: { label: "Routing", icon: Spinner, className: "text-info-ink" },
  starting: { label: "Starting", icon: Spinner, className: "text-info-ink" },
  running: { label: "Running", icon: Spinner, className: "text-info-ink" },
  waiting_for_tool: { label: "Waiting for tool", icon: Clock, className: "text-warn-ink" },
  waiting_for_user: { label: "Needs your input", icon: WarningCircle, className: "text-warn-ink" },
  cancelling: { label: "Cancelling", icon: Spinner, className: "text-warn-ink" },
  recovering: { label: "Recovering", icon: Spinner, className: "text-warn-ink" },
  completed: { label: "Completed", icon: CheckCircle, className: "text-good-ink" },
  failed: { label: "Failed", icon: XCircle, className: "text-bad-ink" },
  cancelled: { label: "Cancelled", icon: Prohibit, className: "text-text2" },
};

const BASE_FILTERS = new Set([
  "all",
  "active",
  "completed",
  "running",
  "queued",
  "failed",
  "cancelled",
]);

export function statusLabel(status: ExecutionStatus): string {
  return STATUS_META[status]?.label ?? status;
}

export function ExecutionStatusIcon({ status }: { status: ExecutionStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.queued;
  const StatusIcon = meta.icon;
  return (
    <StatusIcon
      size={16}
      weight={status === "completed" || status === "failed" ? "fill" : "regular"}
      className={`shrink-0 ${meta.className}`}
      aria-hidden="true"
    />
  );
}

function matchesFilter(status: ExecutionStatus, filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "active") return ACTIVE_STATUSES.includes(status);
  return status === filter;
}

const COMBINING_MARKS = /[\u0300-\u036f]/g;

function fold(value: string): string {
  return value.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
}

export function ExecutionsPage() {
  const { orgId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const [searchParams, setSearchParams] = useSearchParams();

  const rawFilter = searchParams.get("status") ?? "all";
  const filter = BASE_FILTERS.has(rawFilter) || rawFilter in STATUS_META ? rawFilter : "all";
  const query = searchParams.get("q") ?? "";

  function updateParams(updates: Record<string, string>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(updates)) {
      if (!value || value === "all") next.delete(key);
      else next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  }

  const execs = useQuery({
    queryKey: ["executions", orgId],
    queryFn: () =>
      api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token }),
    refetchInterval: 4000,
  });
  const agents = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
  });

  const agentList = agents.data?.agents ?? [];
  const names = new Map(agentList.map((a) => [a.id, a.name]));
  const all = execs.data?.executions ?? [];
  const foldedQuery = fold(query.trim());
  const filtered = all.filter((e) => {
    const agentName = names.get(e.agentId) ?? "";
    const matchesQuery =
      foldedQuery.length === 0 || fold(`${e.task} ${agentName}`).includes(foldedQuery);
    return matchesFilter(e.status, filter) && matchesQuery;
  });

  const stats = [
    { label: "Total", value: all.length, to: { status: "all" } },
    {
      label: "Active",
      value: all.filter((e) => ACTIVE_STATUSES.includes(e.status)).length,
      to: { status: "active" },
    },
    {
      label: "Completed",
      value: all.filter((e) => e.status === "completed").length,
      to: { status: "completed" },
    },
    {
      label: "Failed",
      value: all.filter((e) => e.status === "failed").length,
      to: { status: "failed" },
    },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-text min-[1024px]:text-2xl">Activity</h1>
        <p className="mt-1 text-sm text-text2">
          Every task Kairo ran, with its agent, status, and outcome.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => {
          const active =
            filter === stat.to.status || (stat.to.status === "all" && filter === "all");
          return (
            <button
              key={stat.label}
              type="button"
              onClick={() => updateParams({ status: stat.to.status })}
              aria-pressed={active}
              className={`kairo-touch rounded-md border p-4 text-left transition-colors duration-150 ${
                active
                  ? "border-accent-ink bg-accent-soft"
                  : "border-line bg-surface hover:bg-surface2"
              }`}
            >
              <span className="block text-xs font-medium text-text2">{stat.label}</span>
              <span className="mt-1 block text-2xl font-semibold text-text tabular-nums">
                {stat.value}
              </span>
            </button>
          );
        })}
      </div>

      <Panel className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-sm">
            <MagnifyingGlass
              size={16}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text2"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={query}
              onChange={(e) => updateParams({ q: e.target.value })}
              placeholder="Search tasks or agents…"
              aria-label="Search tasks or agents"
              className="pl-9"
            />
          </div>
          <Select
            value={filter}
            onChange={(e) => updateParams({ status: e.target.value })}
            aria-label="Filter by status"
            className="sm:w-52"
          >
            <option value="all">All statuses</option>
            <option value="active">Active only</option>
            <option value="completed">Completed</option>
            <option value="running">Running</option>
            <option value="queued">Queued</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
            {!BASE_FILTERS.has(filter) && filter in STATUS_META && (
              <option value={filter}>{statusLabel(filter as ExecutionStatus)}</option>
            )}
          </Select>
        </div>

        {execs.isPending ? (
          <div className="space-y-3 p-4" role="status">
            <span className="sr-only">Loading tasks</span>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="kairo-skeleton h-16 w-full" />
            ))}
          </div>
        ) : execs.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 p-6 text-sm text-text2">
            <span>Could not load activity. Your session is still active.</span>
            <button
              type="button"
              onClick={() => execs.refetch()}
              className="min-h-9 rounded-sm border border-control-border bg-surface px-3 text-xs font-medium text-text hover:bg-surface2"
            >
              Retry loading
            </button>
          </div>
        ) : (
          <div className="divide-y divide-line">
            {filtered.map((e) => {
              const label = statusLabel(e.status);
              return (
                <Link
                  key={e.id}
                  to={`/orgs/${orgId}/executions/${e.id}`}
                  className="flex min-h-16 items-center justify-between gap-4 p-4 transition-colors duration-150 hover:bg-surface2"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-text">
                        {names.get(e.agentId) ?? "Automatic routing"}
                      </span>
                      <span className="font-mono text-xs text-text2">{e.id.slice(0, 8)}</span>
                      <span className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-surface2 px-2 py-0.5 text-xs font-medium text-text">
                        <ExecutionStatusIcon status={e.status} />
                        {label}
                      </span>
                    </div>
                    <div dir="auto" className="mt-1 line-clamp-2 break-words text-sm text-text2">
                      {e.task}
                    </div>
                    <div className="mt-2 text-xs text-text2">
                      Created {new Date(e.createdAt).toLocaleString()}
                      {e.finishedAt
                        ? ` · Finished ${new Date(e.finishedAt).toLocaleTimeString()}`
                        : ""}
                    </div>
                  </div>
                  <ArrowUpRight size={16} className="shrink-0 text-text2" aria-hidden="true" />
                </Link>
              );
            })}
            {filtered.length === 0 && (
              <div className="p-6">
                <Empty>
                  {all.length
                    ? "No tasks match these filters. Clear the status filter or search again."
                    : "No tasks yet. Write one from New task to see it here."}
                </Empty>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
