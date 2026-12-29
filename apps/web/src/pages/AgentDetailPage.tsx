import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Agent, AgentStatus, Execution } from "../api/types";
import { Badge, Button, Empty, Field, Panel, Select, TextArea } from "../components/ui";
import { useAuth } from "../store/auth";

export function AgentDetailPage() {
  const { orgId = "", agentId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const qc = useQueryClient();
  const nav = useNavigate();
  const agent = useQuery({
    queryKey: ["agent", orgId, agentId],
    queryFn: () => api<Agent>(`/v1/organizations/${orgId}/agents/${agentId}`, { token }),
  });
  const execs = useQuery({
    queryKey: ["executions", orgId],
    queryFn: () =>
      api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token }),
  });
  const [task, setTask] = useState("Inspect the workspace and report what you verified.");
  const [error, setError] = useState<string | null>(null);

  const setStatus = useMutation({
    mutationFn: (status: "active" | "paused" | "archived") =>
      api<Agent>(`/v1/organizations/${orgId}/agents/${agentId}/status`, {
        method: "PATCH",
        token,
        body: JSON.stringify({ status }),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["agent", orgId, agentId] });
      await qc.invalidateQueries({ queryKey: ["agents", orgId] });
    },
  });
  const run = useMutation({
    mutationFn: () =>
      api<Execution>(`/v1/organizations/${orgId}/executions`, {
        method: "POST",
        token,
        body: JSON.stringify({ agentId, task }),
      }),
    onSuccess: async (execution) => {
      await qc.invalidateQueries({ queryKey: ["executions", orgId] });
      nav(`/orgs/${orgId}/executions/${execution.id}`);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Failed to start execution"),
  });

  const a = agent.data;
  const configValue = (key: string, fallback = "-"): string => {
    if (!a) return fallback;
    const value = a.configuration[key];
    return typeof value === "string" && value ? value : fallback;
  };
  const mine = (execs.data?.executions ?? []).filter((e) => e.agentId === agentId).slice(0, 10);
  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm text-muted">
            <Link to={`/orgs/${orgId}/agents`} className="underline">
              Agents
            </Link>{" "}
            / {a?.name ?? agentId}
          </div>
          <h1 className="mt-1 text-2xl font-semibold">{a?.name ?? "Agent"}</h1>
          {a?.description && <p className="text-sm text-muted">{a.description}</p>}
        </div>
        {a && (
          <Badge tone={a.status === "active" ? "good" : a.status === "paused" ? "warn" : "muted"}>
            {a.status}
          </Badge>
        )}
      </div>
      {a && (
        <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
          <Panel className="space-y-4 p-4">
            <div className="text-sm font-medium">Configuration</div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <div className="text-xs text-muted">Provider</div>
                <div>{configValue("modelProvider")}</div>
              </div>
              <div>
                <div className="text-xs text-muted">Model</div>
                <div>{configValue("model")}</div>
              </div>
              <div>
                <div className="text-xs text-muted">Harness</div>
                <div>{configValue("harnessVersion")}</div>
              </div>
              <div>
                <div className="text-xs text-muted">Memory</div>
                <div>{configValue("memoryScope")}</div>
              </div>
            </div>
            <div>
              <div className="text-xs text-muted">System instructions</div>
              <pre className="mt-1 whitespace-pre-wrap rounded-md border border-line bg-bg p-3 text-xs text-muted">
                {configValue("systemInstructions", "(none)")}
              </pre>
            </div>
            <div className="flex items-center gap-2">
              <Select
                value={a.status}
                onChange={(e) => setStatus.mutate(e.target.value as AgentStatus)}
                className="max-w-40"
              >
                <option value="active">active</option>
                <option value="paused">paused</option>
                <option value="archived">archived</option>
              </Select>
              <span className="text-xs text-muted">Update status</span>
            </div>
          </Panel>
          <Panel className="space-y-4 p-4">
            <div className="text-sm font-medium">Start execution</div>
            <Field label="Task">
              <TextArea rows={6} value={task} onChange={(e) => setTask(e.target.value)} />
            </Field>
            {error && <div className="text-sm text-danger">{error}</div>}
            <Button
              onClick={() => run.mutate()}
              disabled={run.isPending || !task.trim() || a.status !== "active"}
            >
              {run.isPending ? "Starting..." : "Run agent"}
            </Button>
            {a.status !== "active" && (
              <div className="text-xs text-muted">Agent must be active to run.</div>
            )}
          </Panel>
        </div>
      )}
      <Panel className="p-4">
        <div className="mb-3 text-sm font-medium">Recent executions</div>
        <div className="space-y-2">
          {mine.map((e) => (
            <Link
              key={e.id}
              to={`/orgs/${orgId}/executions/${e.id}`}
              className="flex items-center justify-between rounded-md border border-line bg-bg/40 p-3 hover:bg-panel2"
            >
              <div className="min-w-0">
                <div className="truncate text-sm">{e.task}</div>
                <div className="text-xs text-muted">{new Date(e.createdAt).toLocaleString()}</div>
              </div>
              <Badge
                tone={
                  e.status === "completed"
                    ? "good"
                    : e.status === "failed"
                      ? "bad"
                      : e.status === "running"
                        ? "warn"
                        : "muted"
                }
              >
                {e.status}
              </Badge>
            </Link>
          ))}
          {mine.length === 0 && <Empty>No executions for this agent yet.</Empty>}
        </div>
      </Panel>
    </div>
  );
}
