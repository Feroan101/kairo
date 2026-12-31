import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Execution, ExecutionStatus, ProviderConnection } from "../src/api/types";
import {
  buildOnboardingFacts,
  computeTourPopoverPosition,
  getTourStepMeta,
  isStepDone,
  isStepSkipped,
  nextTourStep,
  ONBOARDING_STEPS,
  type OnboardingFacts,
  previousTourStep,
  shouldShowOnboardingGuide,
  summarizeOnboarding,
  TOUR_STEPS,
} from "../src/lib/onboarding";
import { useAppearance } from "../src/store/appearance";
import { ONBOARDING_STEP_IDS, useOnboarding } from "../src/store/onboarding";

function makeConnection(overrides: Partial<ProviderConnection> = {}): ProviderConnection {
  return {
    id: "conn-1",
    organizationId: "org-1",
    type: "openai",
    name: "OpenAI",
    status: "active",
    baseUrlConfigured: false,
    hasCredential: true,
    settings: {},
    validationStatus: "valid",
    validationCode: null,
    discoveredModelCount: 1,
    lastValidatedAt: null,
    credentialUpdatedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeExecution(status: ExecutionStatus): Execution {
  return {
    id: `exec-${status}`,
    organizationId: "org-1",
    agentId: "agent-1",
    requestedByUserId: null,
    status,
    task: "Inspect workspace",
    correlationId: null,
    startedAt: null,
    finishedAt: null,
    cancellationRequestedAt: null,
    cancellationReason: null,
    failureCode: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const EMPTY_FACTS: OnboardingFacts = {
  hasAnyExecution: false,
  hasCompletedExecution: false,
  hasReadyProvider: false,
  isDemo: false,
};

function getStepMetaAt(step: number | null) {
  const meta = getTourStepMeta(step);
  if (!meta) throw new Error(`Expected tour meta for step ${String(step)}`);
  return meta;
}

describe("onboarding facts and step resolution", () => {
  it("exposes the five canonical steps in order", () => {
    expect(ONBOARDING_STEPS.map((s) => s.id)).toEqual([...ONBOARDING_STEP_IDS]);
  });

  it("derives facts from real executions and active provider connections", () => {
    expect(
      buildOnboardingFacts(
        [],
        [makeConnection({ type: "openai", hasCredential: false, status: "active" })],
        false,
      ).hasReadyProvider,
    ).toBe(false);

    expect(
      buildOnboardingFacts(
        [],
        [makeConnection({ type: "ollama", hasCredential: false, status: "active" })],
        false,
      ).hasReadyProvider,
    ).toBe(true);

    expect(
      buildOnboardingFacts(
        [],
        [makeConnection({ type: "ollama", hasCredential: false, status: "disabled" })],
        false,
      ).hasReadyProvider,
    ).toBe(false);

    const runningOnly = buildOnboardingFacts([makeExecution("running")], [], false);
    expect(runningOnly.hasAnyExecution).toBe(true);
    expect(runningOnly.hasCompletedExecution).toBe(false);

    const completed = buildOnboardingFacts(
      [makeExecution("failed"), makeExecution("completed")],
      [],
      false,
    );
    expect(completed.hasCompletedExecution).toBe(true);
  });

  it("distinguishes done, skipped, and unresolved steps", () => {
    const state = useOnboarding.getState();
    state.resetOnboarding();
    state.skipStep("first-task");

    let current = useOnboarding.getState();
    expect(isStepSkipped("first-task", current, EMPTY_FACTS)).toBe(true);
    expect(isStepDone("first-task", current, EMPTY_FACTS)).toBe(false);

    let summary = summarizeOnboarding(current, EMPTY_FACTS);
    expect(summary.doneCount).toBe(0);
    expect(summary.resolvedCount).toBe(1);
    expect(summary.cardVisible).toBe(true);

    current.skipStep("first-task");
    current.markDone("first-task");
    current = useOnboarding.getState();
    expect(current.skipped).not.toContain("first-task");
    expect(isStepDone("first-task", current, EMPTY_FACTS)).toBe(true);
    expect(isStepSkipped("first-task", current, EMPTY_FACTS)).toBe(false);

    summary = summarizeOnboarding(current, EMPTY_FACTS);
    expect(summary.doneCount).toBe(1);
    expect(summary.resolvedCount).toBe(1);
  });
});

describe("onboarding user journey and store actions", () => {
  let memory: Map<string, string>;

  beforeEach(() => {
    memory = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memory.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memory.set(k, String(v));
      },
      removeItem: (k: string) => {
        memory.delete(k);
      },
    });
    vi.stubGlobal("document", {
      documentElement: {
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
      },
      querySelector: () => null,
    });
    useOnboarding.getState().resetOnboarding();
    useAppearance.setState({
      theme: "obsidian",
      accent: "teal",
      previewTheme: null,
      previewAccent: null,
    });
  });

  afterEach(() => {
    useOnboarding.getState().resetOnboarding();
    vi.unstubAllGlobals();
  });

  it("reaches 5/5 allResolved through normal guide, tour, and appearance actions", () => {
    expect(summarizeOnboarding(useOnboarding.getState(), EMPTY_FACTS).cardVisible).toBe(true);

    useOnboarding.getState().markDone("welcome");

    useOnboarding.getState().skipStep("setup");
    useOnboarding.getState().markDone("setup");
    expect(useOnboarding.getState().skipped).not.toContain("setup");

    const factsAfterCompletion = buildOnboardingFacts(
      [makeExecution("completed")],
      [makeConnection()],
      false,
    );
    expect(isStepDone("welcome", useOnboarding.getState(), factsAfterCompletion)).toBe(true);
    expect(isStepDone("setup", useOnboarding.getState(), factsAfterCompletion)).toBe(true);
    expect(isStepDone("first-task", useOnboarding.getState(), factsAfterCompletion)).toBe(true);

    useOnboarding.getState().startTour(0);
    expect(useOnboarding.getState().tourStep).toBe(0);

    let step = useOnboarding.getState().tourStep;
    const visited: string[] = [];
    while (step !== null) {
      visited.push(getStepMetaAt(step).target);
      useOnboarding.getState().setTourStep(step);
      step = nextTourStep(step);
      if (step !== null) useOnboarding.getState().setTourStep(step);
    }
    useOnboarding.getState().finishTour();

    expect(visited).toEqual(["primary-nav", "route-trace", "customize"]);
    expect(useOnboarding.getState().tourStep).toBe(null);
    expect(useOnboarding.getState().exploreDone).toBe(true);
    expect(isStepDone("explore", useOnboarding.getState(), factsAfterCompletion)).toBe(true);

    useAppearance.getState().setTheme("marble");
    expect(isStepDone("personalize", useOnboarding.getState(), factsAfterCompletion)).toBe(true);

    const summary = summarizeOnboarding(useOnboarding.getState(), factsAfterCompletion);
    expect(summary.doneCount).toBe(5);
    expect(summary.resolvedCount).toBe(5);
    expect(summary.total).toBe(5);
    expect(summary.allResolved).toBe(true);
    expect(summary.cardVisible).toBe(false);
  });

  it("finishing the tour clears a previous skip of explore", () => {
    useOnboarding.getState().skipStep("explore");
    expect(useOnboarding.getState().skipped).toContain("explore");

    useOnboarding.getState().startTour(0);
    useOnboarding.getState().finishTour();

    const state = useOnboarding.getState();
    expect(state.skipped).not.toContain("explore");
    expect(state.exploreDone).toBe(true);
    expect(state.tourStep).toBe(null);
    expect(isStepDone("explore", state, EMPTY_FACTS)).toBe(true);
  });

  it("skips remaining, dismisses, and reopens without stale state", () => {
    useOnboarding.getState().startTour(2);
    useOnboarding.getState().dismiss();
    expect(useOnboarding.getState().dismissed).toBe(true);
    expect(useOnboarding.getState().tourStep).toBe(null);

    useOnboarding.getState().reopen();
    expect(useOnboarding.getState().dismissed).toBe(false);

    useOnboarding.getState().skipAll();
    useOnboarding.getState().dismiss();
    const skippedSummary = summarizeOnboarding(useOnboarding.getState(), EMPTY_FACTS);
    expect(skippedSummary.resolvedCount).toBe(5);
    expect(skippedSummary.doneCount).toBe(0);
    expect(skippedSummary.allResolved).toBe(true);
    expect(skippedSummary.cardVisible).toBe(false);

    useOnboarding.getState().reopen();
    const reopened = summarizeOnboarding(useOnboarding.getState(), EMPTY_FACTS);
    expect(reopened.cardVisible).toBe(true);
    expect(reopened.resolvedCount).toBe(0);
  });

  it("marks appearanceTouched on appearance mutations but not discardPreview alone", () => {
    const actions: Array<[string, () => void]> = [
      ["setTheme", () => useAppearance.getState().setTheme("marble")],
      ["toggleTheme", () => useAppearance.getState().toggleTheme()],
      ["preview", () => useAppearance.getState().preview({ accent: "blue" })],
      ["applyPreview", () => useAppearance.getState().applyPreview()],
      ["applyAccent explicit", () => useAppearance.getState().applyAccent("purple")],
      ["applyAccent implicit", () => useAppearance.getState().applyAccent()],
      ["resetAccent", () => useAppearance.getState().resetAccent()],
    ];

    for (const [label, run] of actions) {
      useOnboarding.getState().resetOnboarding();
      expect(useOnboarding.getState().appearanceTouched, label).toBe(false);
      run();
      expect(useOnboarding.getState().appearanceTouched, label).toBe(true);
      expect(isStepDone("personalize", useOnboarding.getState(), EMPTY_FACTS), label).toBe(true);
    }

    useOnboarding.getState().resetOnboarding();
    useAppearance.getState().discardPreview();
    expect(useOnboarding.getState().appearanceTouched).toBe(false);

    useAppearance.getState().preview({ accent: "green" });
    useOnboarding.getState().setAppearanceTouched(false);
    useAppearance.getState().discardPreview();
    expect(useOnboarding.getState().appearanceTouched).toBe(false);
  });

  it("persists completion state in localStorage", () => {
    useOnboarding.getState().markDone("welcome");
    useOnboarding.getState().setAppearanceTouched(true);
    expect(memory.size).toBeGreaterThan(0);
    const stored = Array.from(memory.values())[0];
    if (!stored) throw new Error("Expected persisted onboarding state");
    const parsed = JSON.parse(stored) as { manualDone: string[]; appearanceTouched: boolean };
    expect(parsed.manualDone).toContain("welcome");
    expect(parsed.appearanceTouched).toBe(true);
  });
});

describe("onboarding guide visibility and tour geometry", () => {
  beforeEach(() => {
    useOnboarding.getState().resetOnboarding();
  });

  it("computes guide visibility from cardVisible, ?setup=1, and active tour", () => {
    useOnboarding.getState().dismiss();
    let summary = summarizeOnboarding(useOnboarding.getState(), EMPTY_FACTS);
    expect(summary.cardVisible).toBe(false);

    expect(shouldShowOnboardingGuide(summary, true, false)).toBe(true);
    expect(shouldShowOnboardingGuide(summary, false, false)).toBe(false);
    expect(shouldShowOnboardingGuide(summary, true, true)).toBe(false);

    useOnboarding.getState().reopen();
    summary = summarizeOnboarding(useOnboarding.getState(), EMPTY_FACTS);
    expect(shouldShowOnboardingGuide(summary, false, false)).toBe(true);
    expect(shouldShowOnboardingGuide(summary, false, true)).toBe(false);
  });

  it("keeps tour step bounds aligned with TOUR_STEPS", () => {
    expect(TOUR_STEPS).toHaveLength(3);
    expect(TOUR_STEPS.map((s) => s.target)).toEqual(["primary-nav", "route-trace", "customize"]);
    expect(TOUR_STEPS.map((s) => s.step)).toEqual([0, 1, 2]);

    expect(getTourStepMeta(null)).toBe(null);
    expect(getTourStepMeta(-1)).toBe(null);
    expect(getTourStepMeta(3)).toBe(null);
    expect(getTourStepMeta(0.5)).toBe(null);
    expect(getTourStepMeta(0)?.target).toBe("primary-nav");
    expect(getTourStepMeta(2)?.target).toBe("customize");

    expect(nextTourStep(0)).toBe(1);
    expect(nextTourStep(1)).toBe(2);
    expect(nextTourStep(2)).toBe(null);
    expect(previousTourStep(0)).toBe(0);
    expect(previousTourStep(2)).toBe(1);

    useOnboarding.getState().setTourStep(5);
    expect(useOnboarding.getState().tourStep).toBe(null);
    useOnboarding.getState().setTourStep(2);
    expect(useOnboarding.getState().tourStep).toBe(2);
  });

  it("positions tour popovers below, above, to the right, or clamped inside the viewport", () => {
    const viewport = { width: 1280, height: 800 };
    const popover = { width: 320, height: 200 };

    const below = computeTourPopoverPosition(
      { top: 100, bottom: 160, left: 40, right: 240, width: 200, height: 60 },
      viewport,
      popover,
    );
    expect(below).toEqual({ left: 40, top: 172 });

    const above = computeTourPopoverPosition(
      { top: 700, bottom: 780, left: 400, right: 600, width: 200, height: 80 },
      viewport,
      popover,
    );
    expect(above).toEqual({ left: 400, top: 488 });

    const right = computeTourPopoverPosition(
      { top: 180, bottom: 620, left: 0, right: 220, width: 220, height: 440 },
      viewport,
      popover,
    );
    expect(right).toEqual({ left: 232, top: 180 });

    const tightViewport = { width: 360, height: 240 };
    const smallPopover = { width: 320, height: 200 };
    const clamped = computeTourPopoverPosition(
      { top: 80, bottom: 200, left: 20, right: 340, width: 320, height: 120 },
      tightViewport,
      smallPopover,
    );
    expect(clamped.left).toBeGreaterThanOrEqual(12);
    expect(clamped.top).toBeGreaterThanOrEqual(12);
    expect(clamped.left + smallPopover.width).toBeLessThanOrEqual(tightViewport.width - 12);
    expect(clamped.top + smallPopover.height).toBeLessThanOrEqual(tightViewport.height - 12);

    const noTarget = computeTourPopoverPosition(null, viewport, popover);
    expect(noTarget.left).toBeGreaterThanOrEqual(12);
    expect(noTarget.left + popover.width).toBeLessThanOrEqual(viewport.width - 12);
    expect(noTarget.top).toBeGreaterThanOrEqual(12);
    expect(noTarget.top + popover.height).toBeLessThanOrEqual(viewport.height - 12);
  });
});
