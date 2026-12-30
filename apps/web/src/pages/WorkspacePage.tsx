import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Bookmark,
  Check,
  ChevronRight,
  Code2,
  Cpu,
  FileText,
  Image,
  Loader2,
  Search,
  Settings2,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type {
  Agent,
  Execution,
  ProviderConnection,
  ProviderModel,
  TaskRouteResult,
} from "../api/types";
import { Badge, Button, Field, Input, Panel, Select, TextArea } from "../components/ui";
import { useAuth } from "../store/auth";
import { useDrafts } from "../store/drafts";
import { usePreferences } from "../store/preferences";

type ManualSelection = {
  agentId: string;
  provider: string;
  model: string;
  providerConnectionId: string;
  enabled: boolean;
};
type TaskRouteBody = {
  task: string;
  manual?: {
    agentId?: string;
    provider?: string;
    model?: string;
    providerConnectionId?: string;
  };
};

const suggestions = [
  {
    label: "Research a topic",
    task: "Research the tradeoffs between Postgres row-level security and application-layer tenancy, with sources.",
    icon: Search,
  },
  {
    label: "Build an app",
    task: "Build a small React app that tracks daily habits, includes local persistence, and verify the build.",
    icon: Code2,
  },
  {
    label: "Write a document",
    task: "Write a concise launch brief for a self-hosted AI agent platform, including risks and rollout steps.",
    icon: FileText,
  },
  {
    label: "Create an image brief",
    task: "Create a creative brief for a product launch image with a minimal, premium visual direction.",
    icon: Image,
  },
];

function configOf(agent?: Agent | null): Record<string, unknown> {
  return agent ? (agent.configuration ?? {}) : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function capabilityLabels(model?: ProviderModel | null): string[] {
  if (!model) return [];
  const caps = model.capabilities ?? {};
  const result: string[] = [];
  if (caps.toolCalls === true) result.push("tool calls");
  if (caps.structuredOutput === true) result.push("structured output");
  if (caps.streaming === true) result.push("streaming");
  return result;
}

export function WorkspacePage({ embedded = false }: { embedded?: boolean }) {
  const { orgId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const token = useAuth((s) => s.token);
  const nav = useNavigate();
  const qc = useQueryClient();
  const defaultMode = usePreferences((s) => s.defaultMode);
  const showCapabilities = usePreferences((s) => s.showCapabilities);
  const drafts = useDrafts((s) => s.drafts);
  const saveDraft = useDrafts((s) => s.save);
  const removeDraft = useDrafts((s) => s.remove);
  const [task, setTask] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showChange, setShowChange] = useState(false);
  const [manual, setManual] = useState<ManualSelection>({
    enabled: defaultMode === "manual",
    agentId: "",
    provider: "",
    model: "",
    providerConnectionId: "",
  });

  const agents = useQuery({
    queryKey: ["agents", orgId],
    queryFn: () => api<{ agents: Agent[] }>(`/v1/organizations/${orgId}/agents`, { token }),
  });
  const providers = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
  });
  const agentList = agents.data?.agents ?? [];
  const connectionList = providers.data?.connections ?? [];

  const draftId = searchParams.get("draft");
  useEffect(() => {
    if (!draftId) return;
    const draft = drafts.find((d) => d.id === draftId);
    if (draft) setTask(draft.task);
  }, [draftId, drafts]);

  const agentParam = searchParams.get("agent");
  useEffect(() => {
    if (!agentParam) return;
    const agent = agentList.find((a) => a.id === agentParam);
    if (agent) {
      setManual((m) =>
        m.enabled && m.agentId === agent.id ? m : { ...m, enabled: true, agentId: agent.id },
      );
    }
  }, [agentParam, agentList]);

  const routeBody = useMemo<TaskRouteBody>(
    () => ({
      task: task.trim() || "Help me with a task",
      manual: manual.enabled
        ? {
            agentId: manual.agentId || undefined,
            provider: manual.provider || undefined,
            model: manual.model || undefined,
            providerConnectionId: manual.providerConnectionId || undefined,
          }
        : undefined,
    }),
    [task, manual],
  );

  const route = useQuery({
    queryKey: ["task-route", orgId, routeBody],
    queryFn: () =>
      api<TaskRouteResult>(`/v1/organizations/${orgId}/task-route`, {
        method: "POST",
        token,
        body: JSON.stringify(routeBody),
      }),
    enabled: !!token && !!orgId,
  });

  useEffect(() => {
    const recommended = route.data?.agent;
    if (manual.agentId || !recommended || !route.data) return;
    const config = configOf(agentList.find((a) => a.id === recommended.id));
    setManual((m) => ({
      ...m,
      agentId: recommended.id,
      provider: route.data?.provider || asString(config.modelProvider) || "",
      model: route.data?.model || asString(config.model) || "",
      providerConnectionId: route.data?.providerConnectionId ?? "",
    }));
  }, [route.data, manual.agentId, agentList]);

  const preview = route.data;
  const selectedAgent = agentList.find(
    (a) => a.id === (manual.enabled ? manual.agentId : preview?.agent?.id),
  );
  const effectiveProvider = manual.enabled ? manual.provider : (preview?.provider ?? "");
  const effectiveModel = manual.enabled ? manual.model : (preview?.model ?? "");
  const selectedConnection =
    connectionList.find(
      (p) =>
        p.status === "active" &&
        (manual.providerConnectionId
          ? p.id === manual.providerConnectionId
          : p.type === effectiveProvider),
    ) ?? null;
  const models = useQuery({
    queryKey: ["provider-models", orgId, selectedConnection?.id],
    queryFn: () =>
      api<{ models: ProviderModel[] }>(
        `/v1/organizations/${orgId}/providers/${selectedConnection?.id}/models`,
        { token },
      ),
    enabled: !!selectedConnection?.id && !!token && showChange,
  });
  const availableModels = (models.data?.models ?? []).filter((m) => m.available);
  const selectedModel = availableModels.find((m) => m.modelId === effectiveModel);

  const run = useMutation({
    mutationFn: async () => {
      const trimmed = task.trim();
      if (!trimmed) throw new Error("Describe a task to get started.");
      const resolved = await api<TaskRouteResult>(`/v1/organizations/${orgId}/task-route`, {
        method: "POST",
        token,
        body: JSON.stringify({
          task: trimmed,
          manual: manual.enabled
            ? {
                agentId: manual.agentId || undefined,
                provider: manual.provider || undefined,
                model: manual.model || undefined,
                providerConnectionId: manual.providerConnectionId || undefined,
              }
            : undefined,
        }),
      });
      if (manual.enabled && !resolved.compatible) {
        throw new Error(resolved.warnings[0] ?? "This selection is not compatible.");
      }
      let agentId = resolved.agent?.id;
      if (!agentId && manual.enabled && manual.agentId) {
        agentId = manual.agentId;
      }
      if (manual.enabled && agentId) {
        const agent = await api<Agent>(`/v1/organizations/${orgId}/agents/${agentId}`, { token });
        if (agent.status !== "active")
          throw new Error(`${agent.name} is ${agent.status}. Choose an active agent.`);
      }
      const payload: Record<string, unknown> = { task: trimmed };
      if (agentId) payload.agentId = agentId;
      if (manual.enabled && (manual.provider || manual.model || manual.providerConnectionId)) {
        payload.manual = {
          ...(manual.agentId ? { agentId: manual.agentId } : {}),
          ...(manual.provider ? { provider: manual.provider } : {}),
          ...(manual.model ? { model: manual.model } : {}),
          ...(manual.providerConnectionId
            ? { providerConnectionId: manual.providerConnectionId }
            : {}),
        };
      }
      return api<Execution>(`/v1/organizations/${orgId}/executions`, {
        method: "POST",
        token,
        body: JSON.stringify(payload),
      });
    },
    onSuccess: async (execution) => {
      setError(null);
      if (draftId) removeDraft(draftId);
      if (searchParams.has("draft")) setSearchParams({}, { replace: true });
      await qc.invalidateQueries({ queryKey: ["executions", orgId] });
      nav(`/orgs/${orgId}/executions/${execution.id}`);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Failed to start task"),
  });

  const canStart = task.trim().length > 0 && !run.isPending;
  const shownAgent = manual.enabled
    ? (selectedAgent?.name ?? preview?.agent?.name ?? "Select an agent")
    : (preview?.agent?.name ?? "Best available agent");
  const shownModel = effectiveModel || "selected automatically";
  const shownProvider = effectiveProvider ? ` · ${effectiveProvider}` : "";
  const capabilities = manual.enabled
    ? capabilityLabels(selectedModel)
    : preview?.primary
      ? [
          ...(preview.primary.capabilities.streaming ? ["streaming"] : []),
          ...(preview.primary.capabilities.toolCalls ? ["tool calls"] : []),
          ...(preview.primary.capabilities.structuredOutput ? ["structured output"] : []),
        ]
      : [];
  const reason = manual.enabled
    ? "You chose this agent and model for the task."
    : (preview?.reason ?? "Kairo will choose the best available agent and model.");
  const candidates = agentList
    .filter((a) => a.status === "active" && a.id !== preview?.agent?.id)
    .map((a) => {
      const config = configOf(a);
      return {
        agentId: a.id,
        name: a.name,
        provider: asString(config.modelProvider) || null,
        model: asString(config.model) || null,
      };
    });

  return (
    <div
      className={
        embedded
          ? "mx-auto flex w-full max-w-5xl flex-col gap-5"
          : "mx-auto flex w-full max-w-5xl flex-col gap-8"
      }
    >
      {!embedded && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-line bg-panel/50 px-3 py-1 text-xs text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" /> Ready
            </div>
            <h1 className="max-w-3xl text-4xl font-semibold tracking-tight sm:text-5xl">
              What are we working on?
            </h1>
            <p className="max-w-2xl text-base leading-7 text-muted">
              Describe anything you want to research, create, analyse, or build.
            </p>
          </div>
          {drafts.length > 0 && (
            <button
              type="button"
              className="flex items-center gap-2 rounded-lg border border-line bg-panel/40 px-3 py-2 text-xs text-muted hover:text-text"
              onClick={() => nav(`/orgs/${orgId}/new?tab=drafts`)}
            >
              <Bookmark size={14} /> {drafts.length} saved {drafts.length === 1 ? "task" : "tasks"}
            </button>
          )}
        </div>
      )}

      <Panel className="overflow-hidden border-line bg-surface">
        <TextArea
          value={task}
          onChange={(e) => setTask(e.target.value)}
          rows={embedded ? 5 : 6}
          maxLength={10000}
          aria-label="Task description"
          data-task-composer=""
          placeholder="Describe your task. Kairo will choose the right agent and model..."
          className="min-h-[160px] resize-y border-0 bg-transparent px-5 py-5 text-base leading-7 text-text placeholder:text-muted focus:border-0"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canStart) {
              e.preventDefault();
              run.mutate();
            }
          }}
        />
        <div className="flex flex-col gap-4 border-t border-line px-5 py-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    type="button"
                    key={s.label}
                    onClick={() => setTask(s.task)}
                    className="flex items-center gap-1.5 rounded-full border border-line bg-bg/40 px-3 py-1.5 text-xs text-muted hover:border-accent/40 hover:text-text"
                  >
                    <Icon size={12} /> {s.label}
                  </button>
                );
              })}
            </div>
            <div className="text-xs text-muted">
              Press <span className="font-mono text-text/70">Ctrl/Cmd + Enter</span> to start.
            </div>
            {error && <div className="text-sm text-red-300">{error}</div>}
            {!error && manual.enabled && preview && !preview.compatible && (
              <div className="text-sm text-amber-200">
                {preview.warnings[0] ?? "Selected configuration is not compatible."}
              </div>
            )}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              tone="ghost"
              onClick={() => saveDraft(task)}
              disabled={!task.trim()}
              aria-label="Save draft"
            >
              <Bookmark size={15} />
            </Button>
            <Button onClick={() => run.mutate()} disabled={!canStart} className="min-w-[160px]">
              {run.isPending ? (
                <span className="flex items-center justify-center gap-2">
                  <Loader2 size={15} className="animate-spin" /> Starting...
                </span>
              ) : (
                <span className="flex items-center justify-center gap-2">
                  Start task <ArrowRight size={15} />
                </span>
              )}
            </Button>
          </div>
        </div>
      </Panel>

      <Panel className="overflow-hidden">
        <div
          data-tour="route-trace"
          className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Sparkles size={15} className="text-accent" />
              <span className="font-medium">
                {manual.enabled ? "Manual selection" : "Automatic selection"}
              </span>
              {!manual.enabled && <Badge tone="good">Recommended</Badge>}
              {preview?.taskKind && <Badge tone="muted">{preview.taskKind}</Badge>}
              {preview && (
                <Badge tone={preview.compatible ? "good" : "warn"}>
                  {preview.compatible ? "Compatible" : "Needs attention"}
                </Badge>
              )}
            </div>
            <div className="text-lg font-medium">{shownAgent}</div>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <span className="text-text/90">{shownModel}</span>
              {shownProvider && <span>{shownProvider}</span>}
              {capabilities.slice(0, 4).map((c) => (
                <span key={c} className="rounded-full border border-line px-2 py-0.5 text-xs">
                  {c}
                </span>
              ))}
            </div>
            <div className="text-xs text-muted">
              {route.isLoading ? "Resolving the best available execution path..." : reason}
            </div>
            {showCapabilities && preview?.warnings?.length ? (
              <div className="text-xs text-amber-200/90">{preview.warnings.join(" ")}</div>
            ) : null}
            {route.isError && (
              <div className="text-xs text-red-300">
                Selection service unavailable. Check the control plane connection.
              </div>
            )}
          </div>
          <Button
            tone="ghost"
            onClick={() => setShowChange(true)}
            className="self-start sm:self-auto"
          >
            <span className="flex items-center gap-2">
              <Settings2 size={14} /> Change
            </span>
          </Button>
        </div>
        {!manual.enabled && candidates.length > 0 && (
          <div className="grid gap-px border-t border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
            {candidates.slice(0, 3).map((candidate, index) => (
              <button
                type="button"
                key={candidate.agentId}
                onClick={() => {
                  setManual({
                    enabled: true,
                    agentId: candidate.agentId,
                    provider: candidate.provider ?? "",
                    model: candidate.model ?? "",
                    providerConnectionId: "",
                  });
                  setShowChange(true);
                }}
                className="bg-panel p-4 text-left hover:bg-panel2/70"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{candidate.name}</span>
                  {index === 0 && <Badge tone="good">Top match</Badge>}
                </div>
                <div className="mt-1 text-xs text-muted">
                  {candidate.provider ?? "unknown provider"} · {candidate.model ?? "no model"}
                </div>
                <div className="mt-3 flex items-center gap-1 text-xs text-accent">
                  Use this agent <ChevronRight size={12} />
                </div>
              </button>
            ))}
          </div>
        )}
      </Panel>

      {showChange && (
        <div className="fixed inset-0 z-30 flex items-start justify-center overflow-y-auto bg-black/60 p-4 py-10">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Choose how Kairo runs this task"
            className="w-full max-w-3xl rounded-2xl border border-line bg-panel shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4 border-b border-line p-5">
              <div>
                <div className="text-lg font-semibold">Choose how Kairo runs this task</div>
                <div className="mt-1 text-sm text-muted">
                  Automatic uses the strongest compatible agent. Manual lets you override the
                  selection.
                </div>
              </div>
              <button
                type="button"
                className="rounded-md p-1 text-muted hover:bg-panel2 hover:text-text"
                onClick={() => setShowChange(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="space-y-5 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setManual((m) => ({ ...m, enabled: false }))}
                  className={`rounded-xl border p-4 text-left ${!manual.enabled ? "border-accent/40 bg-accent/5" : "border-line bg-bg/40"}`}
                >
                  <div className="flex items-center gap-2 font-medium">
                    <Wand2 size={16} className="text-accent" /> Automatic
                  </div>
                  <div className="mt-2 text-sm text-muted">
                    Kairo picks the agent, provider, and model.
                  </div>
                  {!manual.enabled && (
                    <div className="mt-3 flex items-center gap-1 text-xs text-accent">
                      <Check size={12} /> Selected
                    </div>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setManual((m) => ({ ...m, enabled: true }))}
                  className={`rounded-xl border p-4 text-left ${manual.enabled ? "border-accent/40 bg-accent/5" : "border-line bg-bg/40"}`}
                >
                  <div className="flex items-center gap-2 font-medium">
                    <Cpu size={16} className="text-accent" /> Manual
                  </div>
                  <div className="mt-2 text-sm text-muted">
                    Override the agent and model for this task.
                  </div>
                  {manual.enabled && (
                    <div className="mt-3 flex items-center gap-1 text-xs text-accent">
                      <Check size={12} /> Selected
                    </div>
                  )}
                </button>
              </div>

              {!manual.enabled ? (
                <div className="space-y-2">
                  <div className="text-xs text-muted">Recommended path</div>
                  <div className="rounded-xl border border-line bg-bg/40 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-medium">{preview?.agent?.name ?? "General Agent"}</div>
                      <Badge tone={preview?.compatible ? "good" : "warn"}>
                        {preview?.compatible ? "Compatible" : "Needs attention"}
                      </Badge>
                    </div>
                    <div className="mt-2 text-sm text-muted">
                      {preview?.provider ?? "provider"} ·{" "}
                      {preview?.model ?? "selected automatically"}
                    </div>
                    <div className="mt-2 text-xs text-muted">
                      {preview?.reason ?? "Resolving..."}
                    </div>
                    {preview && preview.fallbacks.length > 0 && (
                      <div className="mt-1 text-xs text-muted">
                        Fallbacks:{" "}
                        {preview.fallbacks.map((f) => `${f.provider}/${f.model}`).join(", ")}
                      </div>
                    )}
                  </div>
                  <div className="text-xs text-muted">Other compatible agents</div>
                  {candidates
                    .filter((c) => c.agentId !== preview?.agent?.id)
                    .map((candidate) => (
                      <button
                        type="button"
                        key={candidate.agentId}
                        onClick={() =>
                          setManual({
                            enabled: true,
                            agentId: candidate.agentId,
                            provider: candidate.provider ?? "",
                            model: candidate.model ?? "",
                            providerConnectionId: "",
                          })
                        }
                        className="flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-bg/30 p-3 text-left hover:bg-panel2/60"
                      >
                        <div>
                          <div className="text-sm font-medium">{candidate.name}</div>
                          <div className="text-xs text-muted">
                            {candidate.provider} · {candidate.model}
                          </div>
                        </div>
                        <span className="text-xs text-accent">
                          Choose <ChevronRight size={12} className="inline" />
                        </span>
                      </button>
                    ))}
                </div>
              ) : (
                <div className="space-y-4">
                  <Field label="Agent">
                    <Select
                      value={manual.agentId}
                      onChange={(e) => {
                        const id = e.target.value;
                        const agent = agentList.find((a) => a.id === id);
                        const config = configOf(agent);
                        const agentConnId = asString(config.providerConnectionId);
                        const matchedConnection =
                          connectionList.find(
                            (p) => p.status === "active" && p.id === agentConnId,
                          ) ??
                          connectionList.find(
                            (p) =>
                              p.status === "active" && p.type === asString(config.modelProvider),
                          );
                        setManual((m) => ({
                          ...m,
                          enabled: true,
                          agentId: id,
                          provider: matchedConnection?.type ?? asString(config.modelProvider),
                          model: asString(config.model),
                          providerConnectionId: matchedConnection?.id ?? "",
                        }));
                      }}
                    >
                      <option value="">Select agent...</option>
                      {agentList.map((a) => (
                        <option key={a.id} value={a.id} disabled={a.status !== "active"}>
                          {a.name} ({a.status})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Provider connection">
                      <Select
                        value={
                          manual.providerConnectionId ||
                          connectionList.find(
                            (p) => p.status === "active" && p.type === manual.provider,
                          )?.id ||
                          ""
                        }
                        onChange={(e) => {
                          const selected = connectionList.find((p) => p.id === e.target.value);
                          setManual((m) => ({
                            ...m,
                            enabled: true,
                            providerConnectionId: selected?.id ?? "",
                            provider: selected?.type ?? "",
                            model: "",
                          }));
                        }}
                      >
                        <option value="">Select provider...</option>
                        {connectionList
                          .filter((p) => p.status === "active")
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.type})
                            </option>
                          ))}
                      </Select>
                    </Field>
                    <Field label="Model">
                      {availableModels.length > 0 ? (
                        <Select
                          value={manual.model}
                          onChange={(e) =>
                            setManual((m) => ({ ...m, enabled: true, model: e.target.value }))
                          }
                        >
                          <option value="">Select model...</option>
                          {availableModels.map((m) => (
                            <option key={m.id} value={m.modelId}>
                              {m.displayName || m.modelId}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Input
                          value={manual.model}
                          onChange={(e) =>
                            setManual((m) => ({ ...m, enabled: true, model: e.target.value }))
                          }
                          placeholder={effectiveModel || "model id"}
                        />
                      )}
                    </Field>
                  </div>
                  {showCapabilities && selectedModel && (
                    <div className="rounded-lg border border-line bg-bg/40 p-3 text-xs text-muted">
                      Capabilities: {capabilityLabels(selectedModel).join(" · ") || "none reported"}
                    </div>
                  )}
                  {selectedConnection ? (
                    <div className="text-xs text-muted">
                      {models.isLoading
                        ? "Loading discovered models..."
                        : availableModels.length
                          ? "Only available discovered models are listed."
                          : "No discovered models cached. Add them in Providers."}
                    </div>
                  ) : (
                    <div className="text-xs text-muted">
                      No active connection for this provider. Add one in Providers.
                    </div>
                  )}
                  {preview?.warnings?.length ? (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 text-xs text-amber-200">
                      {preview.warnings.join(" ")}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-line p-4">
              <Button
                tone="ghost"
                onClick={() => {
                  setManual((m) => ({ ...m, enabled: false }));
                  setShowChange(false);
                }}
              >
                Use automatic
              </Button>
              <Button
                onClick={() => setShowChange(false)}
                disabled={manual.enabled && !!selectedModel === false && availableModels.length > 0}
              >
                Done
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
