import { ArrowUpRight, Compass, Plus, SlidersHorizontal } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { Dashboard } from "../components/dashboard/Dashboard";
import { buttonClass } from "../components/ui";
import { useOnboarding } from "../store/onboarding";

const SETUP_STEPS = [
  {
    title: "Connect a model provider",
    body: "Add an OpenAI, Anthropic, or Gemini API key, or point Kairo to a local Ollama server.",
    to: "providers",
    linkLabel: "Open providers",
  },
  {
    title: "Review your agents",
    body: "Use an existing agent, edit its tools and model, or create one for a specific kind of work.",
    to: "agents",
    linkLabel: "Open agents",
  },
  {
    title: "Run your first task",
    body: "Write what you want done, check the selected agent, model, and worker, then run it.",
    to: "new",
    linkLabel: "Write a task",
  },
];

function SetupGuideNotice({
  orgId,
  onDismiss,
  headingRef,
}: {
  orgId: string;
  onDismiss: () => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <section
      aria-labelledby="setup-guide-heading"
      className="rounded-md border border-accent-soft-border bg-surface p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-2xl">
          <div className="flex items-center gap-2 text-xs font-medium text-text2">
            <Compass size={16} aria-hidden="true" />
            <span>Getting started</span>
          </div>
          <h2
            id="setup-guide-heading"
            ref={headingRef}
            tabIndex={-1}
            className="mt-2 text-lg font-semibold text-text focus:outline-2 focus:outline-offset-4 focus:outline-accent-ink"
          >
            Three steps to a working task
          </h2>
          <p className="mt-1 text-sm text-text2">
            Nothing is started for you here. Follow the steps in order or jump straight to writing a
            task.
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="kairo-touch min-h-9 rounded-sm border border-control-border bg-surface px-3 py-1.5 text-xs font-medium text-text hover:bg-surface2"
        >
          Dismiss guide
        </button>
      </div>

      <ol className="mt-5 grid gap-4 border-t border-line pt-4 md:grid-cols-3">
        {SETUP_STEPS.map((step, index) => (
          <li key={step.title} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-text2 tabular-nums">0{index + 1}</span>
              <h3 className="text-sm font-semibold text-text">{step.title}</h3>
            </div>
            <p className="text-sm text-text2">{step.body}</p>
            <Link
              to={`/orgs/${orgId}/${step.to}`}
              className="kairo-touch mt-auto inline-flex min-h-9 w-fit items-center gap-1.5 rounded-sm text-xs font-medium text-accent-ink underline-offset-2 hover:underline"
            >
              {step.linkLabel}
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function OverviewPage() {
  const { orgId = "" } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const dismiss = useOnboarding((s) => s.dismiss);

  const setupRequested = searchParams.get("setup") === "1";
  const editing = searchParams.get("editDashboard") === "1";
  const headingRef = useRef<HTMLHeadingElement>(null);
  const customizeButtonRef = useRef<HTMLButtonElement>(null);
  const lastFocusedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!setupRequested) {
      lastFocusedKeyRef.current = null;
      return;
    }
    if (lastFocusedKeyRef.current !== location.key) {
      lastFocusedKeyRef.current = location.key;
      headingRef.current?.focus();
    }
  });

  function dismissGuide() {
    dismiss();
    const next = new URLSearchParams(searchParams);
    next.delete("setup");
    setSearchParams(next, { replace: true });
  }

  function handleEditingChange(nextEditing: boolean) {
    const next = new URLSearchParams(searchParams);
    if (nextEditing) next.set("editDashboard", "1");
    else next.delete("editDashboard");
    setSearchParams(next, { replace: true });
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-text min-[1024px]:text-2xl">Overview</h1>
          <p className="mt-1 text-sm text-text2">
            Run tasks, track active work, and arrange this dashboard around what you need.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            ref={customizeButtonRef}
            type="button"
            data-tour="customize"
            aria-expanded={editing}
            onClick={() => handleEditingChange(true)}
            className={buttonClass("secondary", "min-h-10")}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            Customize
          </button>
          <Link
            to={`/orgs/${orgId}/new`}
            className={buttonClass(editing ? "secondary" : "primary", "min-h-10")}
          >
            <Plus size={16} aria-hidden="true" />
            New task
          </Link>
        </div>
      </div>

      {setupRequested && (
        <SetupGuideNotice orgId={orgId} onDismiss={dismissGuide} headingRef={headingRef} />
      )}

      <Dashboard
        orgId={orgId}
        editing={editing}
        onEditingChange={handleEditingChange}
        customizeButtonRef={customizeButtonRef}
      />
    </div>
  );
}
