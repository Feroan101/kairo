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
