import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api/client";
import type { Worker } from "../api/types";
import { Badge, Button, Empty, Field, Input, Panel } from "../components/ui";
import { useAuth } from "../store/auth";

export function WorkersPage() {
  const { orgId = "" } = useParams();
  const token = useAuth((s) => s.token);
  const qc = useQueryClient();
  const workers = useQuery({
    queryKey: ["workers", orgId],
    queryFn: () => api<{ workers: Worker[] }>(`/v1/organizations/${orgId}/workers`, { token }),
    refetchInterval: 5000,
  });
  const [name, setName] = useState("");
  const [tokenOnce, setTokenOnce] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      api<{ worker: Worker; token: string }>(`/v1/organizations/${orgId}/workers`, {
        method: "POST",
        token,
        body: JSON.stringify({ name }),
      }),
    onSuccess: async (res) => {
      setTokenOnce(res.token);
      setName("");
      setError(null);
      await qc.invalidateQueries({ queryKey: ["workers", orgId] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Failed to register worker"),
  });

  const setEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api<Worker>(`/v1/organizations/${orgId}/workers/${id}`, {
        method: "PATCH",
        token,
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["workers", orgId] });
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Workers</h1>
        <p className="text-sm text-muted">Register workers and monitor connectivity/health.</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <Panel className="p-4">
          <div className="mb-3 text-sm font-medium">Registered workers</div>
          <div className="space-y-2">
            {(workers.data?.workers ?? []).map((w) => (
              <div key={w.id} className="rounded-md border border-line bg-bg/40 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">{w.name}</div>
                    <div className="text-xs text-muted">
                      active jobs: {w.activeExecutions} · last heartbeat:{" "}
                      {w.lastHeartbeatAt ? new Date(w.lastHeartbeatAt).toLocaleString() : "never"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      tone={
                        w.status === "online" ? "good" : w.status === "disabled" ? "bad" : "muted"
                      }
                    >
                      {w.status}
                    </Badge>
                    <Badge
                      tone={
                        w.health === "healthy" ? "good" : w.health === "degraded" ? "warn" : "muted"
                      }
                    >
                      {w.health}
                    </Badge>
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  {w.status === "disabled" ? (
                    <Button
                      tone="ghost"
                      onClick={() => setEnabled.mutate({ id: w.id, enabled: true })}
                    >
                      Enable
                    </Button>
                  ) : (
                    <Button
                      tone="danger"
                      onClick={() => setEnabled.mutate({ id: w.id, enabled: false })}
                    >
                      Disable
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {workers.data && workers.data.workers.length === 0 && (
              <Empty>No workers registered.</Empty>
            )}
          </div>
        </Panel>
        <Panel className="p-4 space-y-4">
          <div>
            <div className="mb-3 text-sm font-medium">Register worker</div>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <Field label="Worker name">
                <Input value={name} onChange={(e) => setName(e.target.value)} required />
              </Field>
              {error && <div className="text-sm text-danger">{error}</div>}
              <Button type="submit" disabled={create.isPending}>
                Create worker token
              </Button>
            </form>
          </div>
          {tokenOnce && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3">
              <div className="text-sm font-medium text-amber-200">Worker token (shown once)</div>
              <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all text-xs text-amber-100">
                {tokenOnce}
              </pre>
              <div className="mt-2 text-xs text-muted">
                Use as `KAIRO_WORKER_TOKEN`. The control plane does not store it in plaintext.
              </div>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
