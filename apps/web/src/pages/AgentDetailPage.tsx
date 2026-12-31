import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Settings2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import type {
  Agent,
  AgentStatus,
  Execution,
  ProviderConnection,
  ProviderModel,
} from "../api/types";
import { ToolPermissionsEditor } from "../components/ToolPermissionsEditor";
import { Badge, Button, Empty, Field, Input, Panel, Select, TextArea } from "../components/ui";
import {
  buildAgentConfigurationInput,
  modelToolIssues,
  readToolPermissions,
  type ToolPermissionEntry,
} from "../lib/agent-config";
import { providerModelsQueryKey } from "../lib/provider-queries";
import { useAuth } from "../store/auth";

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function AgentDetailPage() {
  const { orgId = "", agentId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const qc = useQueryClient();
  const nav = useNavigate();
  const agent = useQuery({
    queryKey: ["agent", orgId, agentId],
    queryFn: () => api<Agent>(`/v1/organizations/${orgId}/agents/${agentId}`, { token }),
  });
  const providers = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
  });
  const execs = useQuery({
    queryKey: ["executions", orgId],
    queryFn: () =>
      api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token }),
  });
  const [task, setTask] = useState("Inspect the workspace and report what you verified.");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editConnectionId, setEditConnectionId] = useState("");
  const [editProvider, setEditProvider] = useState("");
  const [editModel, setEditModel] = useState("");
  const [editSystemInstructions, setEditSystemInstructions] = useState("");
  const [editTools, setEditTools] = useState<ToolPermissionEntry[]>([]);
  const [editMaxToolCalls, setEditMaxToolCalls] = useState("32");
  const [editStreamResponses, setEditStreamResponses] = useState(true);

  const activeConnections = (providers.data?.connections ?? []).filter(
    (c) => c.status === "active",
  );
  const selectedConnection = activeConnections.find((c) => c.id === editConnectionId);
  const connectionModels = useQuery({
    queryKey: providerModelsQueryKey(orgId, selectedConnection?.id),
    queryFn: () =>
      api<{ models: ProviderModel[] }>(
        `/v1/organizations/${orgId}/providers/${selectedConnection?.id}/models`,
        { token },
      ),
    enabled: editing && !!selectedConnection,
  });
  const availableModels = (connectionModels.data?.models ?? []).filter((m) => m.available);
  const selectedModelRecord = availableModels.find((m) => m.modelId === editModel);

  const startEditing = () => {
    if (!agent.data) return;
    const cfg = agent.data.configuration;
    const connId = asString(cfg.providerConnectionId);
    const policy =
      cfg.executionPolicy && typeof cfg.executionPolicy === "object"
        ? (cfg.executionPolicy as Record<string, unknown>)
        : {};
    const settings =
      cfg.modelSettings && typeof cfg.modelSettings === "object"
        ? (cfg.modelSettings as Record<string, unknown>)
        : {};
    setEditName(agent.data.name);
    setEditDescription(agent.data.description ?? "");
    setEditConnectionId(connId);
    setEditProvider(asString(cfg.modelProvider));
    setEditModel(asString(cfg.model));
    setEditSystemInstructions(asString(cfg.systemInstructions));
    setEditTools(readToolPermissions(cfg));
    setEditMaxToolCalls(String(typeof policy.maxToolCalls === "number" ? policy.maxToolCalls : 32));
    setEditStreamResponses(settings.streamResponses !== false);
    setEditing(true);
  };

  const saveConfiguration = useMutation({
    mutationFn: () => {
      const provider = selectedConnection ? selectedConnection.type : editProvider;
      const parsedMaxToolCalls = Number(editMaxToolCalls);
      if (
        !Number.isInteger(parsedMaxToolCalls) ||
        parsedMaxToolCalls < 0 ||
        parsedMaxToolCalls > 100
      ) {
        throw new Error("Max tool calls must be an integer between 0 and 100.");
      }
      return api<Agent>(`/v1/organizations/${orgId}/agents/${agentId}`, {
        method: "PATCH",
        token,
        body: JSON.stringify({
          name: editName.trim(),
          description: editDescription.trim() || null,
          configuration: buildAgentConfigurationInput({
            base: agent.data?.configuration ?? {},
            modelProvider: provider,
            model: editModel,
            providerConnectionId: editConnectionId || null,
            tools: editTools,
            systemInstructions: editSystemInstructions,
            modelSettings: { streamResponses: editStreamResponses },
            executionPolicy: { maxToolCalls: parsedMaxToolCalls },
          }),
        }),
      });
    },
    onSuccess: async () => {
      setEditing(false);
      await qc.invalidateQueries({ queryKey: ["agent", orgId, agentId] });
      await qc.invalidateQueries({ queryKey: ["agents", orgId] });
    },
  });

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
  const currentTools = a ? readToolPermissions(a.configuration) : [];
  const currentGranted = Array.isArray(a?.configuration.grantedPermissions)
    ? a.configuration.grantedPermissions.filter((p): p is string => typeof p === "string")
    : [];
  const mine = (execs.data?.executions ?? []).filter((e) => e.agentId === agentId).slice(0, 10);

  const compatibilityIssues = editing
    ? modelToolIssues(selectedModelRecord?.capabilities, editTools, {
        streamResponses: editStreamResponses,
      })
    : [];
  const missingDiscoveredModel =
    editing &&
    !!selectedConnection &&
    !connectionModels.isLoading &&
    !availableModels.some((m) => m.modelId === editModel);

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
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium">Configuration</div>
              {!editing && (
                <Button tone="ghost" className="px-2.5 py-1 text-xs" onClick={startEditing}>
                  <span className="flex items-center gap-1.5">
                    <Settings2 size={13} /> Edit model & tools
                  </span>
                </Button>
              )}
            </div>

            {editing ? (
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveConfiguration.mutate();
                }}
              >
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Name">
                    <Input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      required
                    />
                  </Field>
                  <Field label="Description">
                    <Input
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                    />
                  </Field>
                </div>
                <Field label="Provider connection (locks model to discovered models)">
                  <Select
                    value={editConnectionId}
                    onChange={(e) => {
                      setEditConnectionId(e.target.value);
                      setEditModel("");
                    }}
                  >
                    <option value="">No connection lock (manual provider/model)</option>
                    {activeConnections.map((connection) => (
                      <option key={connection.id} value={connection.id}>
                        {connection.name} ({connection.type})
                      </option>
                    ))}
                  </Select>
                </Field>
                {editConnectionId ? (
                  <Field label="Model">
                    <Select value={editModel} onChange={(e) => setEditModel(e.target.value)}>
                      <option value="">Select model...</option>
                      {editModel && !availableModels.some((m) => m.modelId === editModel) && (
                        <option value={editModel}>{editModel}</option>
                      )}
                      {availableModels.map((m) => (
                        <option key={m.id} value={m.modelId}>
                          {m.displayName || m.modelId}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Provider type">
                      <Input
                        value={editProvider}
                        onChange={(e) => setEditProvider(e.target.value)}
                        placeholder="openai"
                      />
                    </Field>
                    <Field label="Model ID">
                      <Input
                        value={editModel}
                        onChange={(e) => setEditModel(e.target.value)}
                        placeholder="gpt-4.1-mini"
                      />
                    </Field>
                  </div>
                )}
                <Field label="System instructions">
                  <TextArea
                    rows={3}
                    value={editSystemInstructions}
                    onChange={(e) => setEditSystemInstructions(e.target.value)}
                  />
                </Field>
                <ToolPermissionsEditor
                  tools={editTools}
                  onChange={setEditTools}
                  maxToolCalls={Number(editMaxToolCalls)}
                />
                <div className="grid grid-cols-2 items-end gap-3">
                  <Field label="Max tool calls per run">
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={editMaxToolCalls}
                      onChange={(e) => setEditMaxToolCalls(e.target.value)}
                    />
                  </Field>
                  <label className="flex items-center gap-2 pb-2 text-xs text-muted">
                    <input
                      type="checkbox"
                      checked={editStreamResponses}
                      onChange={(e) => setEditStreamResponses(e.target.checked)}
                    />
                    Stream model responses
                  </label>
                </div>
                {missingDiscoveredModel && (
                  <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-2.5 text-xs text-amber-200">
                    This model is not in the discovered models for the selected connection. Pick a
                    discovered model or choose “No connection lock” to save a manual model ID.
                  </div>
                )}
                {compatibilityIssues.length > 0 && (
                  <div className="space-y-1 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-xs text-amber-200">
                    {compatibilityIssues.map((issue) => (
                      <div key={issue}>{issue}</div>
                    ))}
                  </div>
                )}
                {saveConfiguration.isError && (
                  <div className="text-sm text-danger">
                    {saveConfiguration.error instanceof Error
                      ? saveConfiguration.error.message
                      : "Failed to update agent. Only the creator or an organization admin can edit an agent."}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="submit"
                    disabled={
                      saveConfiguration.isPending ||
                      !editName.trim() ||
                      !editModel.trim() ||
                      compatibilityIssues.length > 0
                    }
                  >
                    {saveConfiguration.isPending ? "Saving..." : "Save changes"}
                  </Button>
                  <Button
                    tone="ghost"
                    disabled={saveConfiguration.isPending}
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </Button>
                </div>
                <div className="text-[11px] text-muted">
                  Only the agent creator or an organization admin can save changes. Model and tool
                  changes apply to new executions and never rewrite past runs.
                </div>
              </form>
            ) : (
              <>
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
                  <div className="mb-1.5 text-xs text-muted">Tools</div>
                  {currentTools.length > 0 ? (
                    <div className="space-y-1.5">
                      {currentTools.map((tool) => (
                        <div
                          key={tool.name}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-bg/40 px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-mono">{tool.name}</span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {tool.permissions.map((permission) => (
                              <span key={permission} className="font-mono text-[10px] text-muted">
                                {permission}
                              </span>
                            ))}
                            <Badge tone={tool.allowed ? "good" : "muted"}>
                              {tool.allowed ? "allowed" : "denied"}
                            </Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-muted">
                      No explicit tool rules configured. Tool access is gated by granted
                      permissions.
                    </div>
                  )}
                </div>
                {currentGranted.length > 0 && (
                  <div className="text-xs text-muted">
                    Granted permissions:{" "}
                    <span className="font-mono text-text/80">{currentGranted.join(", ")}</span>
                  </div>
                )}
                <div>
                  <div className="text-xs text-muted">System instructions</div>
                  <pre className="mt-1 whitespace-pre-wrap rounded-md border border-line bg-bg p-3 text-xs text-muted">
                    {configValue("systemInstructions", "(none)")}
                  </pre>
                </div>
              </>
            )}

            <div className="flex items-center gap-2 border-t border-line pt-3">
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
