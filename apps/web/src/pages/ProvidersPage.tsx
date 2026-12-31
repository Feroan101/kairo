import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api/client";
import type { ProviderConnection } from "../api/types";
import { Badge, Button, Empty, Field, Input, Panel, Select } from "../components/ui";
import { invalidateDiscoveredModels } from "../lib/provider-queries";
import { useAuth } from "../store/auth";

export function ProvidersPage() {
  const { orgId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const qc = useQueryClient();
  const providers = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, { token }),
  });
  const [name, setName] = useState("");
  const [type, setType] = useState<ProviderConnection["type"]>("openai");
  const [credential, setCredential] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api(`/v1/organizations/${orgId}/providers`, {
        method: "POST",
        token,
        body: JSON.stringify({
          name,
          type,
          credential: credential || undefined,
          baseUrl: baseUrl || undefined,
          settings: {},
        }),
      }),
    onSuccess: async () => {
      setName("");
      setCredential("");
      setBaseUrl("");
      setError(null);
      await qc.invalidateQueries({ queryKey: ["providers", orgId] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Failed to create provider"),
  });

  const validate = useMutation({
    mutationFn: (providerId: string) =>
      api(`/v1/organizations/${orgId}/providers/${providerId}/validate`, { method: "POST", token }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["providers", orgId] });
    },
  });
  const discover = useMutation({
    mutationFn: (providerId: string) =>
      api(`/v1/organizations/${orgId}/providers/${providerId}/discover`, {
        method: "POST",
        token,
      }),
    onSuccess: async (_data, providerId) => {
      await invalidateDiscoveredModels(qc, orgId, providerId);
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Providers</h1>
        <p className="text-sm text-muted">
          Configure model provider connections for this organization.
        </p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <Panel className="p-4">
          <div className="mb-3 text-sm font-medium">Connections</div>
          <div className="space-y-2">
            {(providers.data?.connections ?? []).map((p) => (
              <div key={p.id} className="rounded-md border border-line bg-bg/40 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-muted">
                      {p.type} {p.baseUrlConfigured ? "· custom base URL" : ""}{" "}
                      {p.hasCredential ? "· credential set" : "· no credential"}
                    </div>
                  </div>
                  <Badge
                    tone={
                      p.validationStatus === "valid"
                        ? "good"
                        : p.validationStatus === "invalid"
                          ? "bad"
                          : "muted"
                    }
                  >
                    {p.validationStatus}
                  </Badge>
                </div>
                <div className="mt-3 flex gap-2">
                  <Button
                    tone="ghost"
                    onClick={() => validate.mutate(p.id)}
                    disabled={validate.isPending}
                  >
                    Validate
                  </Button>
                  <Button
                    tone="ghost"
                    onClick={() => discover.mutate(p.id)}
                    disabled={discover.isPending}
                  >
                    Discover models
                  </Button>
                  <span className="self-center text-xs text-muted">
                    {p.discoveredModelCount} models
                  </span>
                </div>
              </div>
            ))}
            {providers.data && providers.data.connections.length === 0 && (
              <Empty>No provider connections yet.</Empty>
            )}
          </div>
        </Panel>
        <Panel className="p-4">
          <div className="mb-3 text-sm font-medium">Add connection</div>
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
            <Field label="Type">
              <Select
                value={type}
                onChange={(e) => setType(e.target.value as ProviderConnection["type"])}
              >
                <option value="openai">openai</option>
                <option value="anthropic">anthropic</option>
                <option value="gemini">gemini</option>
                <option value="ollama">ollama</option>
              </Select>
            </Field>
            <Field label="API key / credential (optional for Ollama)">
              <Input
                type="password"
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
              />
            </Field>
            <Field label="Base URL (optional / required for some setups)">
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://..."
              />
            </Field>
            {error && <div className="text-sm text-danger">{error}</div>}
            <Button type="submit" disabled={create.isPending}>
              Save provider
            </Button>
            <div className="text-xs text-muted">
              Credentials are stored by the control plane (encrypted when configured). They are
              never shown after save.
            </div>
          </form>
        </Panel>
      </div>
    </div>
  );
}
