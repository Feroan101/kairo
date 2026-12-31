import {
  ArrowUpRight,
  CheckCircle,
  Circle,
  Compass,
  Play,
  Plus,
  SlidersHorizontal,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { isDemoMode } from "../api/demo";
import type { Execution, ProviderConnection } from "../api/types";
import { Dashboard } from "../components/dashboard/Dashboard";
import { buttonClass } from "../components/ui";
import {
  buildOnboardingFacts,
  isStepDone,
  isStepSkipped,
  ONBOARDING_STEPS,
  type OnboardingFacts,
  type OnboardingStepMeta,
  shouldShowOnboardingGuide,
  summarizeOnboarding,
} from "../lib/onboarding";
import { useAppearance } from "../store/appearance";
import { useAuth } from "../store/auth";
import { useOnboarding } from "../store/onboarding";

type OnboardingSummary = ReturnType<typeof summarizeOnboarding>;
type OnboardingState = ReturnType<typeof useOnboarding.getState>;

function StepPrimaryAction({
  step,
  orgId,
  onEditDashboard,
}: {
  step: OnboardingStepMeta;
  orgId: string;
  onEditDashboard: (editing: boolean) => void;
}) {
  const startTour = useOnboarding((s) => s.startTour);
  const theme = useAppearance((s) => s.theme);
  const setTheme = useAppearance((s) => s.setTheme);
  const linkClass =
    "kairo-touch inline-flex min-h-9 w-fit items-center gap-1.5 rounded-sm text-xs font-medium text-accent-ink underline-offset-2 hover:underline";

  if (step.id === "welcome") {
    return (
      <Link to={`/orgs/${orgId}/new`} className={linkClass}>
        Write a task
        <ArrowUpRight size={14} aria-hidden="true" />
      </Link>
    );
  }
  if (step.id === "setup") {
    return (
      <Link to={`/orgs/${orgId}/providers`} className={linkClass}>
        Open providers
        <ArrowUpRight size={14} aria-hidden="true" />
      </Link>
    );
  }
  if (step.id === "first-task") {
    return (
      <Link to={`/orgs/${orgId}/new`} className={linkClass}>
        Run a task
        <ArrowUpRight size={14} aria-hidden="true" />
      </Link>
    );
  }
  if (step.id === "explore") {
    return (
      <button
        type="button"
        onClick={() => startTour(0)}
        className={buttonClass("secondary", "min-h-9 w-fit px-3 py-1.5 text-xs")}
      >
        <Play size={14} aria-hidden="true" />
        Start tour
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <fieldset
        aria-label="Color theme"
        className="m-0 inline-flex min-w-0 items-center rounded-md border border-control-border bg-surface p-0.5"
      >
        {(["obsidian", "marble"] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={theme === option}
            onClick={() => setTheme(option)}
            className={`min-h-8 rounded-sm px-2.5 text-xs font-medium capitalize ${
              theme === option ? "bg-surface2 text-text" : "text-text2 hover:text-text"
            }`}
          >
            {option}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        onClick={() => onEditDashboard(true)}
        className={buttonClass("secondary", "min-h-9 px-3 py-1.5 text-xs")}
      >
        <SlidersHorizontal size={14} aria-hidden="true" />
        Customize widgets
      </button>
    </div>
  );
}

function OnboardingGuide({
  orgId,
  summary,
  onboarding,
  facts,
  onDismiss,
  onSkipRemaining,
  onEditDashboard,
  headingRef,
}: {
  orgId: string;
  summary: OnboardingSummary;
  onboarding: OnboardingState;
  facts: OnboardingFacts;
  onDismiss: () => void;
  onSkipRemaining: () => void;
  onEditDashboard: (editing: boolean) => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const markDone = useOnboarding((s) => s.markDone);
  const skipStep = useOnboarding((s) => s.skipStep);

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
            <span className="font-mono tabular-nums text-text">
              {summary.doneCount}/{summary.total}
            </span>
          </div>
          <h2
            id="setup-guide-heading"
            ref={headingRef}
            tabIndex={-1}
            className="mt-2 text-lg font-semibold text-text focus:outline-2 focus:outline-offset-4 focus:outline-accent-ink"
          >
            {summary.allResolved ? "You know your way around" : "Set up your workspace"}
          </h2>
          <p className="mt-1 text-sm text-text2">
            {summary.allResolved
              ? "Every item is complete or skipped. You can close this guide now."
              : "Complete these at your own pace, or skip the ones you do not need."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!summary.allResolved && (
            <button
              type="button"
              onClick={onSkipRemaining}
              className="kairo-touch min-h-9 rounded-sm px-3 py-1.5 text-xs font-medium text-text2 hover:bg-surface2 hover:text-text"
            >
              Skip remaining
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            className="kairo-touch min-h-9 rounded-sm border border-control-border bg-surface px-3 py-1.5 text-xs font-medium text-text hover:bg-surface2"
          >
            {summary.allResolved ? "Close guide" : "Dismiss guide"}
          </button>
        </div>
      </div>

      <ol className="mt-4 divide-y divide-line border-t border-line">
        {ONBOARDING_STEPS.map((step, index) => {
          const done = isStepDone(step.id, onboarding, facts);
          const skipped = isStepSkipped(step.id, onboarding, facts);
          const statusLabel = done ? "Done" : skipped ? "Skipped" : "To do";
          return (
            <li
              key={step.id}
              className="flex flex-col gap-3 py-3.5 lg:flex-row lg:items-start lg:gap-6"
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className="mt-0.5 text-text2" aria-hidden="true">
                  {done ? (
                    <CheckCircle size={18} weight="fill" className="text-good-ink" />
                  ) : (
                    <Circle size={18} />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-text2 tabular-nums">0{index + 1}</span>
                    <h3 className="text-sm font-semibold text-text">{step.title}</h3>
                    <span className="rounded-sm border border-line bg-surface2 px-1.5 py-0.5 text-[11px] font-medium text-text2">
                      {statusLabel}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-text2">{step.description}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-7 lg:pl-0">
                <StepPrimaryAction step={step} orgId={orgId} onEditDashboard={onEditDashboard} />
                {!done && (
                  <button
                    type="button"
                    onClick={() => markDone(step.id)}
                    className="kairo-touch min-h-9 rounded-sm px-2.5 text-xs font-medium text-text2 hover:bg-surface2 hover:text-text"
                  >
                    Mark done
                  </button>
                )}
                {!done && !skipped && (
                  <button
                    type="button"
                    onClick={() => skipStep(step.id)}
                    className="kairo-touch min-h-9 rounded-sm px-2.5 text-xs font-medium text-text2 hover:bg-surface2 hover:text-text"
                  >
                    Skip
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function OverviewPage() {
  const { orgId = "" } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const token = useAuth((s) => s.token);
  const onboarding = useOnboarding();
  const skipAll = useOnboarding((s) => s.skipAll);

  const setupRequested = searchParams.get("setup") === "1";
  const editing = searchParams.get("editDashboard") === "1";
  const headingRef = useRef<HTMLHeadingElement>(null);
  const customizeButtonRef = useRef<HTMLButtonElement>(null);
  const lastFocusedKeyRef = useRef<string | null>(null);

  const executionsQuery = useQuery({
    queryKey: ["executions", orgId],
    queryFn: () =>
      api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token }),
    enabled: Boolean(orgId && token),
    staleTime: 15_000,
  });
  const providersQuery = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, {
        token,
      }),
    enabled: Boolean(orgId && token),
    staleTime: 15_000,
  });

  const facts = buildOnboardingFacts(
    executionsQuery.data?.executions ?? [],
    providersQuery.data?.connections ?? [],
    isDemoMode(),
  );
  const summary = summarizeOnboarding(onboarding, facts);
  const showGuide = shouldShowOnboardingGuide(
    summary,
    setupRequested,
    onboarding.tourStep !== null,
  );

  useEffect(() => {
    if (!setupRequested) {
      lastFocusedKeyRef.current = null;
      return;
    }
    if (showGuide && lastFocusedKeyRef.current !== location.key) {
      lastFocusedKeyRef.current = location.key;
      headingRef.current?.focus();
    }
  });

  function dismissGuide() {
    onboarding.dismiss();
    const next = new URLSearchParams(searchParams);
    next.delete("setup");
    setSearchParams(next, { replace: true });
  }

  function handleSkipRemaining() {
    skipAll();
    dismissGuide();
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

      {showGuide && (
        <OnboardingGuide
          orgId={orgId}
          summary={summary}
          onboarding={onboarding}
          facts={facts}
          onDismiss={dismissGuide}
          onSkipRemaining={handleSkipRemaining}
          onEditDashboard={handleEditingChange}
          headingRef={headingRef}
        />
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
