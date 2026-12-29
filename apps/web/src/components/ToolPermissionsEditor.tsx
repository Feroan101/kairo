import { ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  computeGrantedPermissions,
  KNOWN_TOOL_CATALOG,
  PERMISSION_NAME_PATTERN,
  removeToolPermission,
  setToolAllowed,
  TOOL_NAME_PATTERN,
  type ToolPermissionEntry,
  upsertToolPermission,
} from "../lib/agent-config";
import { Badge, Button, Input } from "./ui";

export function ToolPermissionsEditor({
  tools,
  onChange,
  maxToolCalls,
}: {
  tools: ToolPermissionEntry[];
  onChange: (tools: ToolPermissionEntry[]) => void;
  maxToolCalls?: number;
}) {
  const [customName, setCustomName] = useState("");
  const [customPermissions, setCustomPermissions] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);

  const knownNames = new Set(KNOWN_TOOL_CATALOG.map((tool) => tool.name));
  const customTools = tools.filter((tool) => !knownNames.has(tool.name));
  const granted = computeGrantedPermissions(tools);
  const anyAllowed = tools.some((tool) => tool.allowed);

  const toggleKnown = (name: string, defaultPermissions: string[], allowed: boolean) => {
    onChange(setToolAllowed(tools, name, allowed, defaultPermissions));
  };

  const addCustomTool = () => {
    const trimmedName = customName.trim();
    if (!TOOL_NAME_PATTERN.test(trimmedName)) {
      setCustomError(
        "Tool name must start with a letter and use 1–64 letters, numbers, ., _, or -.",
      );
      return;
    }
    const permissions = customPermissions
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    for (const permission of permissions) {
      if (!PERMISSION_NAME_PATTERN.test(permission)) {
        setCustomError(
          `Invalid permission "${permission}". Use lowercase names like command.execute.`,
        );
        return;
      }
    }
    try {
      onChange(
        upsertToolPermission(tools, {
          name: trimmedName,
          allowed: true,
          permissions,
        }),
      );
      setCustomName("");
      setCustomPermissions("");
      setCustomError(null);
    } catch (error) {
      setCustomError(error instanceof Error ? error.message : "Invalid tool rule");
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-line bg-bg/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-text">
          <ShieldCheck size={14} className="text-accent" /> Tool permissions
        </div>
        <span className="text-[11px] text-muted">
          {tools.filter((tool) => tool.allowed).length} allowed
        </span>
      </div>

      <div className="space-y-2">
        {KNOWN_TOOL_CATALOG.map((known) => {
          const entry = tools.find((tool) => tool.name === known.name);
          const allowed = entry?.allowed ?? false;
          const permissions = entry?.permissions ?? known.permissions;
          return (
            <label
              key={known.name}
              className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                allowed ? "border-accent/30 bg-accent/5" : "border-line bg-bg/40"
              }`}
            >
              <input
                type="checkbox"
                className="mt-1"
                checked={allowed}
                onChange={(event) => toggleKnown(known.name, permissions, event.target.checked)}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium">{known.label}</span>
                  <Badge tone={allowed ? "good" : "muted"}>{allowed ? "allowed" : "denied"}</Badge>
                </div>
                <div className="text-[11px] leading-4 text-muted">{known.description}</div>
                {permissions.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {permissions.map((permission) => (
                      <span
                        key={permission}
                        className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-muted"
                      >
                        {permission}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </label>
          );
        })}

        {customTools.map((tool) => (
          <div
            key={tool.name}
            className="flex items-center justify-between gap-2 rounded-lg border border-line bg-bg/40 p-2.5"
          >
            <div className="min-w-0">
              <div className="font-mono text-xs">{tool.name}</div>
              <div className="truncate text-[11px] text-muted">
                {tool.permissions.join(", ") || "no extra permissions"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={tool.allowed ? "good" : "muted"}>
                {tool.allowed ? "allowed" : "denied"}
              </Badge>
              <Button
                tone="ghost"
                className="px-2 py-1 text-xs"
                aria-label={`Toggle ${tool.name}`}
                onClick={() =>
                  onChange(setToolAllowed(tools, tool.name, !tool.allowed, tool.permissions))
                }
              >
                {tool.allowed ? "Deny" : "Allow"}
              </Button>
              <button
                type="button"
                className="rounded p-1 text-muted hover:text-danger"
                aria-label={`Remove ${tool.name}`}
                onClick={() => onChange(removeToolPermission(tools, tool.name))}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        ))}
      </div>

      <details className="text-xs">
        <summary className="cursor-pointer text-muted hover:text-text">
          Advanced: add a custom tool rule
        </summary>
        <div className="mt-2 space-y-2">
          <Input
            value={customName}
            placeholder="Tool name (e.g. filesystem.read)"
            onChange={(event) => setCustomName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addCustomTool();
              }
            }}
          />
          <Input
            value={customPermissions}
            placeholder="Permissions, comma separated (e.g. filesystem.read)"
            onChange={(event) => setCustomPermissions(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addCustomTool();
              }
            }}
          />
          {customError && <div className="text-[11px] text-danger">{customError}</div>}
          <Button tone="ghost" className="px-2 py-1 text-xs" onClick={addCustomTool}>
            Add / update rule
          </Button>
        </div>
      </details>

      {granted.length > 0 && (
        <div className="text-[11px] text-muted">
          Granted permissions: <span className="font-mono text-text/80">{granted.join(", ")}</span>
        </div>
      )}
      {maxToolCalls === 0 && anyAllowed && (
        <div className="text-[11px] text-amber-200">
          maxToolCalls is 0: allowed tools will still be blocked by the execution policy budget.
        </div>
      )}
    </div>
  );
}
