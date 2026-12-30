import { Check, CheckCircle, Copy, type Icon, WarningCircle } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

const SKELETON_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6", "sk-7", "sk-8"];

const numberFormatter = new Intl.NumberFormat("en");

const CODE_LABELS: Record<string, string> = {
  VALID: "Key verified",
  DISCOVERY_UNSUPPORTED: "Model discovery is not supported by this provider",
  PROVIDER_UNAUTHORIZED: "API key was rejected — check credentials",
  PROVIDER_RATE_LIMITED: "Provider rate limit reached",
  PROVIDER_TIMEOUT: "Provider timed out",
  PROVIDER_UNAVAILABLE: "Provider is unavailable right now",
  PROVIDER_INVALID_RESPONSE: "Provider returned an unexpected response",
  PROVIDER_REQUEST_FAILED: "Request to provider failed",
  EXECUTION_FINISHED: "Task already finished",
  EXECUTION_NOT_FOUND: "Task no longer exists",
  AGENT_INACTIVE: "Selected agent is not active",
  AGENT_NOT_FOUND: "Selected agent no longer exists",
  NO_AVAILABLE_PROVIDER: "No compatible provider is available",
  NO_COMPATIBLE_MODEL: "No compatible model is available",
  PROVIDER_ERROR: "Model provider returned an error",
  MODEL_ERROR: "Model request failed",
  WORKER_OFFLINE: "No worker was online",
  WORKER_UNAVAILABLE: "Worker became unavailable",
  LEASE_EXPIRED: "Worker lease expired",
  TIMEOUT: "Timed out while running",
  TOOL_ERROR: "A tool call failed",
  INVALID_MODEL_OUTPUT: "Model returned invalid output",
  INTERNAL_ERROR: "Unexpected internal error",
  CANCELLED: "Cancelled by user",
  USER_CANCELLED: "Cancelled by user",
};

export const PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Claude (Anthropic)",
  gemini: "Gemini",
  ollama: "Ollama",
  openai: "OpenAI",
};

export const TASK_KIND_LABELS: Record<string, string> = {
  research: "Research",
  coding: "Coding",
  writing: "Writing",
  creative: "Creative",
  general: "General",
};

export const COMPLEXITY_LABELS: Record<string, string> = {
  simple: "Simple",
  moderate: "Moderate",
  complex: "Complex",
};

export function formatCount(value: number): string {
  return numberFormatter.format(Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
}

export function pluralWord(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${formatCount(count)} ${pluralWord(count, singular, pluralForm)}`;
}

export function humanizeCode(code: string | null | undefined, fallback = "Unspecified"): string {
  if (!code?.trim()) return fallback;
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  const spaced = code.replace(/[_-]+/g, " ").trim();
  if (!spaced) return fallback;
  const lower = code === code.toUpperCase() ? spaced.toLowerCase() : spaced;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export function providerLabel(type: string | null | undefined): string {
  if (!type) return "Provider not selected";
  return PROVIDER_LABELS[type] ?? humanizeCode(type, type);
}

export function formatRelativeTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${pluralWord(hours, "hour")} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} ${pluralWord(days, "day")} ago`;
  return date.toLocaleDateString("en", { month: "short", day: "numeric" });
}

export function middleTruncate(value: string, max = 30): string {
  if (value.length <= max) return value;
  const keep = max - 1;
  const left = Math.ceil(keep * 0.6);
  const right = Math.floor(keep * 0.4);
  return `${value.slice(0, left)}…${value.slice(value.length - right)}`;
}

export function useElementWidth<T extends HTMLElement>(initialWidth = 0) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(initialWidth);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(el.getBoundingClientRect().width);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return { ref, width };
}

function useCopyModel(model: string) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function copy() {
    try {
      if (!navigator.clipboard) return;
      await navigator.clipboard.writeText(model);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return { copied, copy };
}

export function CopyModelId({
  model,
  max = 28,
  size = "normal",
}: {
  model: string;
  max?: number;
  size?: "normal" | "large";
}) {
  const { copied, copy } = useCopyModel(model);

  return (
    <span className="group relative inline-flex min-w-0 max-w-full items-center gap-1">
      <code
        className={`min-w-0 truncate font-mono text-text ${size === "large" ? "text-sm" : "text-xs"}`}
      >
        <span aria-hidden="true">{middleTruncate(model, max)}</span>
        <span className="sr-only">{model}</span>
      </code>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? `Copied ${model}` : `Copy model ID ${model}`}
        className="icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
      >
        {copied ? (
          <Check size={14} className="text-good-ink" aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
      </button>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-0 z-50 mb-1 max-w-xs break-all rounded-sm border border-control-border bg-elevated px-2 py-1 font-mono text-xs text-text opacity-0 transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
      >
        {model}
      </span>
      <span aria-live="polite" className="sr-only">
        {copied ? "Model ID copied" : ""}
      </span>
    </span>
  );
}

export function ModelIdLink({ model, to, max = 32 }: { model: string; to: string; max?: number }) {
  const { copied, copy } = useCopyModel(model);

  return (
    <span className="group relative inline-flex min-w-0 max-w-full items-center gap-1">
      <Link
        to={to}
        className="min-w-0 truncate font-mono text-xs text-text hover:text-accent-ink hover:underline"
      >
        <span aria-hidden="true">{middleTruncate(model, max)}</span>
        <span className="sr-only">{model}</span>
      </Link>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? `Copied ${model}` : `Copy model ID ${model}`}
        className="icon-btn inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
      >
        {copied ? (
          <Check size={14} className="text-good-ink" aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
      </button>
      <span
        role="tooltip"
        className="pointer-events-none invisible absolute bottom-full left-0 z-50 mb-1 max-w-xs break-all rounded-sm border border-control-border bg-elevated px-2 py-1 font-mono text-xs text-text opacity-0 transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
      >
        {model}
      </span>
      <span aria-live="polite" className="sr-only">
        {copied ? "Model ID copied" : ""}
      </span>
    </span>
  );
}

export function DelayedSkeleton({ label, lines = 4 }: { label: string; lines?: number }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setVisible(true), 200);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <div role="status" className="p-1">
      <span className="sr-only">{label}</span>
      {visible ? (
        <div aria-hidden="true" className="space-y-2">
          {SKELETON_KEYS.slice(0, Math.min(lines, SKELETON_KEYS.length)).map((key) => (
            <div key={key} className="kairo-skeleton h-10 w-full" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function PartialErrorNote({
  message,
  onRetry,
  retrying = false,
}: {
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-bad-border bg-surface2 px-3 py-2 text-xs text-bad-ink">
      <span className="flex min-w-0 items-start gap-1.5">
        <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="break-words">{message}</span>
      </span>
      {onRetry && (
        <button
          type="button"
          disabled={retrying}
          onClick={() => void onRetry()}
          className="min-h-7 shrink-0 rounded-sm border border-control-border bg-surface px-2.5 font-medium text-text hover:bg-surface2 disabled:opacity-50"
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      )}
    </div>
  );
}

export function ErrorBlock({
  message,
  onRetry,
  retrying = false,
}: {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="flex h-full flex-col items-start justify-center gap-3 p-1">
      <div className="flex items-start gap-2 text-sm text-bad-ink">
        <WarningCircle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
        <p className="break-words">{message}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="min-h-8 rounded-sm border border-control-border bg-surface px-3 text-xs font-medium text-text hover:bg-surface2 disabled:opacity-50"
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}

export function EmptyNote({
  children,
  actionTo,
  actionLabel,
}: {
  children: ReactNode;
  actionTo?: string;
  actionLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <p className="min-w-0 flex-1 break-words text-xs text-text2">{children}</p>
      {actionTo && actionLabel && (
        <Link
          to={actionTo}
          className="inline-flex min-h-8 shrink-0 items-center rounded-sm border border-control-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface2"
        >
          {actionLabel}
        </Link>
      )}
    </div>
  );
}

export function MoreFooter({
  shown,
  total,
  to,
  noun,
}: {
  shown: number;
  total: number;
  to: string;
  noun: string;
}) {
  if (total <= shown) return null;
  return (
    <div className="shrink-0 border-t border-line px-3 py-2 text-xs text-text2">
      Showing {formatCount(shown)} of {formatCount(total)} {total === 1 ? noun : `${noun}s`} ·{" "}
      <Link
        to={to}
        className="font-medium text-text underline underline-offset-2 hover:text-accent-ink"
      >
        and {formatCount(total - shown)} more — View all
      </Link>
    </div>
  );
}

export function StatusWord({
  label,
  icon: IconComponent = CheckCircle,
  className = "text-text2",
  weight = "regular",
}: {
  label: string;
  icon?: Icon;
  className?: string;
  weight?: "regular" | "fill" | "light";
}) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${className}`}>
      <IconComponent size={14} weight={weight} className="shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
