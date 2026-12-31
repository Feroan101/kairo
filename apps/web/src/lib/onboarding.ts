import type { Execution, ProviderConnection } from "../api/types";
import type { OnboardingStepId, PersistedOnboarding } from "../store/onboarding";
import { ONBOARDING_STEP_IDS } from "../store/onboarding";

export interface OnboardingFacts {
  hasAnyExecution: boolean;
  hasCompletedExecution: boolean;
  hasReadyProvider: boolean;
  isDemo: boolean;
}

export interface OnboardingStepMeta {
  id: OnboardingStepId;
  title: string;
  description: string;
}

export const ONBOARDING_STEPS: readonly OnboardingStepMeta[] = [
  {
    id: "welcome",
    title: "Write your first task",
    description:
      "Describe what you want done. Kairo shows the agent, model provider, and worker it routes the task to before you run it.",
  },
  {
    id: "setup",
    title: "Connect a model provider",
    description:
      "Add an API key for OpenAI, Anthropic, or Gemini, or point Kairo to an Ollama server on your network.",
  },
  {
    id: "first-task",
    title: "Run a task to completion",
    description:
      "Start a task and follow its job on a worker until it finishes. Failed runs keep their logs so you can retry.",
  },
  {
    id: "explore",
    title: "See how the bench fits together",
    description:
      "Three short pointers show where navigation, live routing, and dashboard controls live.",
  },
  {
    id: "personalize",
    title: "Pick your accent and layout",
    description:
      "Choose Obsidian or Marble, preview an accent before saving it, and arrange Overview widgets to fit your work.",
  },
];

export function isStepDone(
  id: OnboardingStepId,
  state: PersistedOnboarding,
  facts: OnboardingFacts,
): boolean {
  if (state.manualDone.includes(id)) return true;
  switch (id) {
    case "welcome":
      return facts.hasAnyExecution;
    case "setup":
      return facts.hasReadyProvider;
    case "first-task":
      return facts.hasCompletedExecution;
    case "explore":
      return state.exploreDone;
    case "personalize":
      return state.appearanceTouched;
  }
}

export function isStepSkipped(
  id: OnboardingStepId,
  state: PersistedOnboarding,
  facts: OnboardingFacts,
): boolean {
  return !isStepDone(id, state, facts) && state.skipped.includes(id);
}

export function summarizeOnboarding(state: PersistedOnboarding, facts: OnboardingFacts) {
  let doneCount = 0;
  let resolvedCount = 0;
  for (const id of ONBOARDING_STEP_IDS) {
    if (isStepDone(id, state, facts)) {
      doneCount += 1;
      resolvedCount += 1;
    } else if (state.skipped.includes(id)) {
      resolvedCount += 1;
    }
  }
  return {
    doneCount,
    resolvedCount,
    total: ONBOARDING_STEP_IDS.length,
    allResolved: resolvedCount === ONBOARDING_STEP_IDS.length,
    cardVisible: !state.dismissed && resolvedCount < ONBOARDING_STEP_IDS.length,
  };
}

export function buildOnboardingFacts(
  executions: readonly Execution[],
  connections: readonly ProviderConnection[],
  isDemo: boolean,
): OnboardingFacts {
  return {
    hasAnyExecution: executions.length > 0,
    hasCompletedExecution: executions.some((e) => e.status === "completed"),
    hasReadyProvider: connections.some(
      (c) => c.status === "active" && (c.hasCredential || c.type === "ollama"),
    ),
    isDemo,
  };
}

export function shouldShowOnboardingGuide(
  summary: { cardVisible: boolean },
  setupRequested: boolean,
  tourActive: boolean,
): boolean {
  if (tourActive) return false;
  return summary.cardVisible || setupRequested;
}

export interface TourStepMeta {
  step: number;
  target: string;
  title: string;
  body: string;
}

export const TOUR_STEPS: readonly TourStepMeta[] = [
  {
    step: 0,
    target: "primary-nav",
    title: "Primary navigation",
    body: "Jump between Overview, New task, Activity, Agents, Providers, and Workers from here.",
  },
  {
    step: 1,
    target: "route-trace",
    title: "Live routing preview",
    body: "Describe a task in Dispatch to see the task kind, matched agent, provider model, and worker capacity before running it.",
  },
  {
    step: 2,
    target: "customize",
    title: "Dashboard controls",
    body: "Use Customize to rearrange, resize, add, or hide widgets on your Overview dashboard.",
  },
];

export function getTourStepMeta(step: number | null): TourStepMeta | null {
  if (step === null || !Number.isInteger(step)) return null;
  return TOUR_STEPS.find((item) => item.step === step) ?? null;
}

export function nextTourStep(step: number): number | null {
  const candidate = step + 1;
  return candidate >= 0 && candidate < TOUR_STEPS.length ? candidate : null;
}

export function previousTourStep(step: number): number {
  return Math.max(0, step - 1);
}

export interface TourTargetRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface TourViewportSize {
  width: number;
  height: number;
}

export function computeTourPopoverPosition(
  rect: TourTargetRect | null,
  viewport: TourViewportSize,
  popover: { width: number; height: number } = { width: 320, height: 200 },
  margin = 12,
): { top: number; left: number } {
  const clampLeft = (left: number) =>
    Math.round(
      Math.min(Math.max(left, margin), Math.max(margin, viewport.width - popover.width - margin)),
    );
  const clampTop = (top: number) =>
    Math.round(
      Math.min(Math.max(top, margin), Math.max(margin, viewport.height - popover.height - margin)),
    );

  if (!rect) {
    return {
      left: Math.round(Math.max(margin, (viewport.width - popover.width) / 2)),
      top: clampTop(viewport.height - popover.height - 24),
    };
  }

  const gap = 12;
  if (rect.bottom + gap + popover.height <= viewport.height - margin) {
    return { left: clampLeft(rect.left), top: Math.round(rect.bottom + gap) };
  }
  if (rect.top - gap - popover.height >= margin) {
    return { left: clampLeft(rect.left), top: Math.round(rect.top - gap - popover.height) };
  }
  if (rect.right + gap + popover.width <= viewport.width - margin) {
    return { left: Math.round(rect.right + gap), top: clampTop(rect.top) };
  }
  return { left: clampLeft(rect.left), top: clampTop(rect.bottom + gap) };
}
