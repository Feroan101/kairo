import { CheckCircle, Clock, WarningCircle } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import type { Job, JobStatus, TaskRouteResult, Worker } from "../../api/types";
import {
  COMPLEXITY_LABELS,
  CopyModelId,
  formatCount,
  plural,
  providerLabel,
  TASK_KIND_LABELS,
  useElementWidth,
} from "./shared";

const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: "Queued",
  claimed: "Claimed",
  accepted: "Accepted",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const JOB_STATUS_TONES: Record<JobStatus, string> = {
  queued: "text-text2",
  claimed: "text-info-ink",
  accepted: "text-info-ink",
  running: "text-info-ink",
  completed: "text-good-ink",
  failed: "text-bad-ink",
  cancelled: "text-text2",
};

export interface PostRunTraceInfo {
  workerName: string | null;
  jobStatus: JobStatus;
  attempt: number;
  maxAttempts: number;
}

export function RoutingTrace({
  orgId,
  route,
  loading = false,
  error = null,
  onRetry,
  taskText = "",
  workers,
  jobs,
  postRun,
}: {
  orgId: string;
  route?: TaskRouteResult;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  taskText?: string;
  workers?: Worker[];
  jobs?: Job[];
  postRun?: PostRunTraceInfo | null;
}) {
  const { ref, width } = useElementWidth<HTMLOListElement>(0);
  const horizontal = width >= 372;

  const onlineWorkers = (workers ?? []).filter((w) => w.status === "online");
  const queuedJobs = (jobs ?? []).filter((j) => j.status === "queued").length;
  const trimmedLength = taskText.trim().length;

  const taskContent = route ? (
    <>
      <p className="text-xs font-medium text-text">
        {TASK_KIND_LABELS[route.taskKind] ?? route.taskKind}
      </p>
      <p className="mt-1 text-xs text-text2">
        {COMPLEXITY_LABELS[route.analysis.complexity] ?? route.analysis.complexity} ·{" "}
        {route.analysis.requiresTools ? "Tools required" : "No tools required"}
      </p>
      <p className="mt-0.5 text-xs text-text2 tabular-nums">
        ~{formatCount(route.analysis.estimatedContextTokens)} context tokens
      </p>
    </>
  ) : error ? (
    <div className="space-y-1.5">
      <p className="flex items-start gap-1 text-xs text-bad-ink">
        <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>Route preview unavailable</span>
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-7 rounded-sm border border-control-border bg-surface px-2 text-xs font-medium text-text hover:bg-surface2"
        >
          Retry preview
        </button>
      )}
    </div>
  ) : loading ? (
    <p className="text-xs text-text2">Checking task requirements…</p>
  ) : trimmedLength > 0 && trimmedLength < 3 ? (
    <p className="text-xs text-text2">Keep typing — preview starts at 3 characters.</p>
  ) : (
    <p className="text-xs text-text2">
      {route ? "Previewing…" : "Enter a task to preview kind, complexity, and context size."}
    </p>
  );

  const agentContent = route ? (
    route.agent ? (
      <>
        <Link
          to={`/orgs/${orgId}/agents/${route.agent.id}`}
          dir="auto"
          className="block break-words text-xs font-medium text-text underline decoration-control-border underline-offset-2 hover:text-accent-ink hover:decoration-accent-ink"
        >
          {route.agent.name}
        </Link>
        {route.agent.status !== "active" ? (
          <p className="mt-1 flex items-center gap-1 text-xs font-medium text-warn-ink">
            <WarningCircle size={14} className="shrink-0" aria-hidden="true" />
            {route.agent.status === "paused" ? "Agent is paused" : "Agent is archived"}
          </p>
        ) : (
          <p className="mt-1 text-xs text-text2">
            {route.mode === "automatic" ? "Automatic selection" : "Manual selection"}
          </p>
        )}
      </>
    ) : (
      <>
        <p className="flex items-start gap-1 text-xs font-medium text-warn-ink">
          <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>No matching agent</span>
        </p>
        <p className="mt-1 break-words text-xs text-text2">
          {route.warnings[0] ?? "Activate an agent for this kind of task before running."}
        </p>
      </>
    )
  ) : (
    <p className="text-xs text-text2">Matched by task kind and capability needs.</p>
  );

  const modelContent = route ? (
    route.primary ? (
      <>
        <p className="text-xs font-medium text-text">{providerLabel(route.primary.provider)}</p>
        <div className="mt-0.5">
          <CopyModelId model={route.primary.model} max={24} />
        </div>
        <p dir="auto" className="mt-1 break-words text-xs text-text2">
          {route.primary.reason || route.reason}
        </p>
        {route.fallbacks.length > 0 && (
          <p className="mt-1 text-xs text-text2 tabular-nums">
            {plural(route.fallbacks.length, "fallback")} if primary fails
          </p>
        )}
        {route.warnings.length > 0 && (
          <p dir="auto" className="mt-1 flex items-start gap-1 break-words text-xs text-warn-ink">
            <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{route.warnings[0]}</span>
          </p>
        )}
      </>
    ) : (
      <>
        <p className="flex items-start gap-1 text-xs font-medium text-warn-ink">
          <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>No compatible model route</span>
        </p>
        <p dir="auto" className="mt-1 break-words text-xs text-text2">
          {route.reason || route.warnings[0] || "Check provider keys and model settings."}
        </p>
      </>
    )
  ) : (
    <p className="text-xs text-text2">Picks a connected provider and model for this task.</p>
  );

  const workerContent = postRun ? (
    <>
      <p dir="auto" className="break-words text-xs font-medium text-text">
        {postRun.workerName ?? "Unassigned worker"}
      </p>
      {!postRun.workerName && (
        <p className="mt-0.5 text-xs text-text2">Waiting for a worker to claim the job</p>
      )}
      <p
        className={`mt-1 flex items-center gap-1 text-xs font-medium ${JOB_STATUS_TONES[postRun.jobStatus]}`}
      >
        {postRun.jobStatus === "failed" ? (
          <WarningCircle size={14} className="shrink-0" aria-hidden="true" />
        ) : postRun.jobStatus === "completed" ? (
          <CheckCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />
        ) : (
          <Clock size={14} className="shrink-0" aria-hidden="true" />
        )}
        <span>{JOB_STATUS_LABELS[postRun.jobStatus]}</span>
      </p>
      <p className="mt-0.5 text-xs text-text2 tabular-nums">
        Attempt {formatCount(postRun.attempt)} of {formatCount(postRun.maxAttempts)}
      </p>
    </>
  ) : !workers ? (
    <p className="text-xs text-text2">Checking worker capacity…</p>
  ) : onlineWorkers.length === 0 ? (
    <>
      <p className="flex items-start gap-1 text-xs font-medium text-warn-ink">
        <WarningCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          {workers.length === 0
            ? "No workers connected — will queue"
            : "No workers online — will queue"}
        </span>
      </p>
      <p className="mt-1 text-xs text-text2">
        <Link
          to={`/orgs/${orgId}/workers`}
          className="underline underline-offset-2 hover:text-text"
        >
          Open workers
        </Link>
        {queuedJobs > 0 ? ` · ${plural(queuedJobs, "job")} already queued` : ""}
      </p>
    </>
  ) : (
    <>
      <p className="flex items-center gap-1 text-xs font-medium text-text">
        <CheckCircle
          size={14}
          weight="fill"
          className="shrink-0 text-good-ink"
          aria-hidden="true"
        />
        <span>{plural(onlineWorkers.length, "worker")} online</span>
      </p>
      <p className="mt-1 text-xs text-text2">
        Assigned to a worker when the job starts
        {queuedJobs > 0 ? ` · ${plural(queuedJobs, "job")} queued` : ""}
      </p>
    </>
  );

  const stations = [
    { label: "Task", content: taskContent },
    { label: "Agent", content: agentContent },
    { label: "Provider · Model", content: modelContent },
    { label: "Worker · Job", content: workerContent },
  ];

  return (
    <section aria-label="Routing trace" data-tour="route-trace" className="min-w-0">
      <ol ref={ref} className={horizontal ? "grid grid-cols-4 gap-2" : "grid grid-cols-1 gap-2"}>
        {stations.map((station, index) => (
          <li
            key={station.label}
            className="flex min-w-0 flex-col rounded-sm border border-line bg-surface2 p-2.5"
          >
            <div className="mb-1 flex items-center justify-between gap-1 text-xs font-medium text-text2">
              <span>{station.label}</span>
              <span className="font-mono tabular-nums">0{index + 1}</span>
            </div>
            <div className="min-w-0">{station.content}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}
