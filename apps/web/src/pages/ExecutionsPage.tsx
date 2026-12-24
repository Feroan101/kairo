import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CheckCircle2, CircleAlert, Clock3, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Agent, Execution } from "../api/types";
import { Badge, Empty, Input, Panel, Select } from "../components/ui";
import { useAuth } from "../store/auth";

function tone(status: string) {
  if (status === "completed") return "good" as const;
  if (status === "failed" || status === "cancelled") return "bad" as const;
  if (status === "running" || status === "starting" || status === "recovering")
    return "warn" as const;
  return "muted" as const;
}

export function ExecutionsPage() {
  const { orgId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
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
  const names = new Map((agents.data?.agents ?? []).map((a) => [a.id, a.name]));
  const all = execs.data?.executions ?? [];
  const filtered = useMemo(
    () =>
      all.filter((e) => {
        const matchesFilter = filter === "all" || e.status === filter;
        const matchesQuery = `${e.task} ${names.get(e.agentId) ?? ""}`
          .toLowerCase()
          .includes(query.toLowerCase());
        return matchesFilter && matchesQuery;
      }),
    [all, filter, query, names],
  );

  const stats = [
    { label: "Total", value: all.length, icon: Clock3 },
    {
      label: "Completed",
      value: all.filter((e) => e.status === "completed").length,
      icon: CheckCircle2,
    },
    {
      label: "Active",
      value: all.filter((e) => ["queued", "starting", "running", "recovering"].includes(e.status))
        .length,
      icon: Clock3,
    },
    {
      label: "Failed",
      value: all.filter((e) => ["failed", "cancelled"].includes(e.status)).length,
      icon: CircleAlert,
    },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Execution history</h1>
        <p className="mt-1 text-sm text-muted">
          Every task Kairo ran, with its agent, status, and outcome.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          return (
            <Panel key={stat.label} className="flex items-center justify-between p-4">
              <div>
                <div className="text-xs text-muted">{stat.label}</div>
                <div className="mt-1 text-2xl font-semibold">{stat.value}</div>
              </div>
              <Icon size={18} className="text-muted" />
            </Panel>
          );
        })}
      </div>
      <Panel className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-sm">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tasks or agents..."
              className="pl-9"
            />
          </div>
          <Select value={filter} onChange={(e) => setFilter(e.target.value)} className="sm:w-48">
            <option value="all">All statuses</option>
            <option value="completed">Completed</option>
            <option value="running">Running</option>
            <option value="queued">Queued</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
        <div className="divide-y divide-line">
          {filtered.map((e) => (
            <Link
              key={e.id}
              to={`/orgs/${orgId}/executions/${e.id}`}
              className="group flex items-center justify-between gap-4 p-4 transition hover:bg-panel2/50"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{names.get(e.agentId) ?? "Agent"}</span>
                  <span className="font-mono text-xs text-muted">{e.id.slice(0, 8)}</span>
                  <Badge tone={tone(e.status)}>{e.status}</Badge>
                </div>
                <div className="mt-1 line-clamp-2 text-sm text-muted">{e.task}</div>
                <div className="mt-2 text-xs text-muted">
                  Created {new Date(e.createdAt).toLocaleString()}
                  {e.finishedAt ? ` · Finished ${new Date(e.finishedAt).toLocaleTimeString()}` : ""}
                </div>
              </div>
              <ArrowUpRight
                size={16}
                className="shrink-0 text-muted transition group-hover:text-accent"
              />
            </Link>
          ))}
          {filtered.length === 0 && (
            <div className="p-6">
              <Empty>
                {all.length
                  ? "No executions match this filter."
                  : "No executions yet. Start one from the workspace."}
              </Empty>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
