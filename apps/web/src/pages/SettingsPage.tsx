import { useQueryClient } from "@tanstack/react-query";
import { Database, RotateCcw, Settings2, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { API_BASE } from "../api/client";
import { isDemoMode, resetDemoState } from "../api/demo";
import { Badge, Button, Field, Panel, Select } from "../components/ui";
import { useAuth } from "../store/auth";
import { usePreferences } from "../store/preferences";

function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description: string;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-line bg-bg/40 p-4">
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="mt-1 block text-xs text-muted">{description}</span>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4 accent-[#7dd3a7]"
      />
    </label>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const showCapabilities = usePreferences((s) => s.showCapabilities);
  const compactEvents = usePreferences((s) => s.compactEvents);
  const defaultMode = usePreferences((s) => s.defaultMode);
  const setShowCapabilities = usePreferences((s) => s.setShowCapabilities);
  const setCompactEvents = usePreferences((s) => s.setCompactEvents);
  const setDefaultMode = usePreferences((s) => s.setDefaultMode);
  const [reset, setReset] = useState(false);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <div>
        <div className="flex items-center gap-2 text-xs text-muted">
          <Settings2 size={14} /> Settings
        </div>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Workspace preferences</h1>
        <p className="mt-1 text-sm text-muted">These settings are stored in this browser.</p>
      </div>

      <Panel className="space-y-4 p-5">
        <div className="text-sm font-medium">Task experience</div>
        <Toggle
          label="Show model capabilities"
          description="Display tool, vision, and context details in the selection panel."
          checked={showCapabilities}
          onChange={setShowCapabilities}
        />
        <Toggle
          label="Compact event timeline"
          description="Reduce vertical spacing in execution activity."
          checked={compactEvents}
          onChange={setCompactEvents}
        />
        <Field label="Default selection mode">
          <Select
            value={defaultMode}
            onChange={(e) => setDefaultMode(e.target.value as "automatic" | "manual")}
          >
            <option value="automatic">Automatic</option>
            <option value="manual">Manual</option>
          </Select>
        </Field>
      </Panel>

      <Panel className="space-y-4 p-5">
        <div className="text-sm font-medium">Connection</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-line bg-bg/40 p-4">
            <div className="flex items-center gap-2 text-xs text-muted">
              <Database size={14} /> API base URL
            </div>
            <div className="mt-2 break-all font-mono text-sm">{API_BASE}</div>
          </div>
          <div className="rounded-lg border border-line bg-bg/40 p-4">
            <div className="flex items-center gap-2 text-xs text-muted">
              <ShieldCheck size={14} /> Mode
            </div>
            <div className="mt-2 flex items-center gap-2 text-sm">
              <Badge tone={isDemoMode() ? "warn" : "good"}>
                {isDemoMode() ? "Demo" : "Backend"}
              </Badge>
              {isDemoMode() ? "Local preview data" : "Connected to control plane"}
            </div>
          </div>
        </div>
        <div className="text-xs text-muted">
          Signed in as {user?.email ?? "unknown"}. Set{" "}
          <span className="font-mono text-text/80">VITE_DEMO_MODE=false</span> and run the control
          plane to use real data.
        </div>
      </Panel>

      {isDemoMode() && (
        <Panel className="space-y-3 border-amber-500/20 bg-amber-500/[0.03] p-5">
          <div className="text-sm font-medium text-amber-200">Demo data</div>
          <div className="text-xs text-muted">
            Reset agents, providers, workers, executions, and events to their original preview
            state.
          </div>
          <Button
            tone="danger"
            onClick={async () => {
              await resetDemoState();
              await qc.invalidateQueries();
              setReset(true);
            }}
            disabled={reset}
          >
            <span className="flex items-center gap-2">
              <RotateCcw size={14} /> {reset ? "Reset" : "Reset demo data"}
            </span>
          </Button>
        </Panel>
      )}
    </div>
  );
}
