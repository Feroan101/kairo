import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Plus, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Agent, ProviderConnection, ProviderModel } from "../api/types";
import { Badge, Button, Empty, Field, Input, Panel, Select, TextArea } from "../components/ui";
import { useAuth } from "../store/auth";

function configOf(agent: Agent): Record<string, unknown> {
  return agent.configuration ?? {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function AgentsPage() {
  const { orgId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const qc = useQueryClient();
  const agents = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
  });
  const providers = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
  });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [systemInstructions, setSystemInstructions] = useState(
    "Inspect the workspace, make the smallest verified change, and report what you checked.",
  );
  const [error, setError] = useState<string | null>(null);

  const connections = (providers.data?.connections ?? []).filter((c) => c.status === "active");
  const selectedConnection = connections.find((c) => c.type === provider);
  const models = useQuery({
    queryKey: ["provider-models", orgId, selectedConnection?.id],
    queryFn: () =>
      api<{ models: ProviderModel[] }>(
        `/v1/organizations/${orgId}/providers/${selectedConnection?.id}/models`,
        { token },
      ),
    enabled: !!selectedConnection,
  });
  const availableModels = useMemo(
    () => (models.data?.models ?? []).filter((m) => m.available),
    [models.data],
  );

  useEffect(() => {
    if (!provider && connections[0]) setProvider(connections[0].type);
  }, [connections, provider]);
  useEffect(() => {
    if (!model && availableModels[0]) setModel(availableModels[0].modelId);
  }, [availableModels, model]);

  const create = useMutation({
    mutationFn: () =>
      api<Agent>(`/v1/organizations/${orgId}/agents`, {
        method: "POST",
        token,
        body: JSON.stringify({
          name,
          description: description || undefined,
          configuration: {
            modelProvider: provider,
            model,
            providerConnectionId: selectedConnection?.id,
            harnessVersion: "0.1.0",
            systemInstructions,
            capabilities: ["tool-calls", "workspace"],
            modelSettings: { temperature: 0.2, maxTokens: 4096, streamResponses: true },
            executionPolicy: {
              maxIterations: 16,
              maxModelRequests: 16,
              maxToolCalls: 32,
              timeoutSeconds: 1200,
            },
            memoryScope: "private",
          },
        }),
      }),
    onSuccess: async () => {
      setName("");
      setDescription("");
      setError(null);
      await qc.invalidateQueries({ queryKey: ["agents", orgId] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Failed to create agent"),
  });

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Agents</h1>
          <p className="mt-1 text-sm text-muted">
            Reusable agent definitions with their own model, instructions, and execution policy.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted">
          <Sparkles size={14} className="text-accent" /> {agents.data?.agents.length ?? 0}{" "}
          configured
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.25fr_1fr]">
        <Panel className="p-5">
          <div className="mb-4 flex items-center justify-between">
            <div className="text-sm font-medium">Existing agents</div>
            <Link to={`/orgs/${orgId}/workspace`} className="text-xs text-accent">
              New task →
            </Link>
          </div>
          <div className="space-y-3">
            {(agents.data?.agents ?? []).map((a) => {
              const config = configOf(a);
              const capabilities = Array.isArray(config.capabilities)
                ? (config.capabilities as unknown[]).filter(
                    (c): c is string => typeof c === "string",
                  )
                : [];
              return (
                <Link
                  key={a.id}
                  to={`/orgs/${orgId}/agents/${a.id}`}
                  className="block rounded-xl border border-line bg-bg/40 p-4 transition hover:border-accent/30 hover:bg-panel2/50"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-panel text-accent">
                        <Bot size={16} />
                      </span>
                      <div>
                        <div className="font-medium">{a.name}</div>
                        <div className="text-xs text-muted">
                          {asString(config.modelProvider)} / {asString(config.model)}
                        </div>
                      </div>
                    </div>
                    <Badge
                      tone={
                        a.status === "active" ? "good" : a.status === "paused" ? "warn" : "muted"
                      }
                    >
                      {a.status}
                    </Badge>
                  </div>
                  {a.description && <div className="mt-3 text-sm text-muted">{a.description}</div>}
                  {capabilities.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {capabilities.map((c) => (
                        <span
                          key={c}
                          className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  )}
                </Link>
              );
            })}
            {agents.data && agents.data.agents.length === 0 && <Empty>No agents yet.</Empty>}
          </div>
        </Panel>
        <Panel className="p-5">
          <div className="mb-4 flex items-center gap-2 text-sm font-medium">
            <Plus size={15} className="text-accent" /> Create agent
          </div>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Description">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Provider">
                <Select
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value);
                    setModel("");
                  }}
                >
                  <option value="">Active providers only</option>
                  {connections.map((c) => (
                    <option key={c.id} value={c.type}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Model">
                <Select value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">Select model...</option>
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.modelId}>
                      {m.displayName || m.modelId}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="System instructions">
              <TextArea
                rows={5}
                value={systemInstructions}
                onChange={(e) => setSystemInstructions(e.target.value)}
              />
            </Field>
            {connections.length === 0 && (
              <div className="text-xs text-amber-200">
                Connect a provider before creating an agent.
              </div>
            )}
            {error && <div className="text-sm text-danger">{error}</div>}
            <Button type="submit" disabled={create.isPending || !name || !provider || !model}>
              Create agent
            </Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}
