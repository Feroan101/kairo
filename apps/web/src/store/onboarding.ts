import { z } from "zod";
import { create } from "zustand";

export const ONBOARDING_STEP_IDS = [
  "welcome",
  "setup",
  "first-task",
  "explore",
  "personalize",
] as const;

export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number];

export function isOnboardingStepId(value: string): value is OnboardingStepId {
  return (ONBOARDING_STEP_IDS as readonly string[]).includes(value);
}

const STORAGE_KEY = "kairo.onboarding.v1";

const persistedSchema = z.object({
  dismissed: z.boolean().default(false),
  skipped: z.array(z.string()).default([]),
  manualDone: z.array(z.string()).default([]),
  exploreDone: z.boolean().default(false),
  tourStep: z.number().int().nullable().default(null),
  appearanceTouched: z.boolean().default(false),
});

export type PersistedOnboarding = z.infer<typeof persistedSchema>;

interface OnboardingState extends PersistedOnboarding {
  markDone: (id: OnboardingStepId) => void;
  skipStep: (id: OnboardingStepId) => void;
  skipAll: () => void;
  dismiss: () => void;
  reopen: () => void;
  setAppearanceTouched: (value: boolean) => void;
  startTour: (step?: number) => void;
  setTourStep: (step: number | null) => void;
  finishTour: () => void;
  resetOnboarding: () => void;
}

const initialDefaults: PersistedOnboarding = {
  dismissed: false,
  skipped: [],
  manualDone: [],
  exploreDone: false,
  tourStep: null,
  appearanceTouched: false,
};

function sanitize(data: PersistedOnboarding): PersistedOnboarding {
  return {
    dismissed: data.dismissed,
    skipped: Array.from(new Set(data.skipped.filter(isOnboardingStepId))),
    manualDone: Array.from(new Set(data.manualDone.filter(isOnboardingStepId))),
    exploreDone: data.exploreDone,
    tourStep:
      data.tourStep !== null && data.tourStep >= 0 && data.tourStep <= 2 ? data.tourStep : null,
    appearanceTouched: data.appearanceTouched,
  };
}

function load(): PersistedOnboarding {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialDefaults;
    const parsed = persistedSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return initialDefaults;
    return sanitize(parsed.data);
  } catch {
    return initialDefaults;
  }
}

function persist(state: PersistedOnboarding) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage unavailable: keep in-memory state working
  }
}

export const useOnboarding = create<OnboardingState>((set, get) => {
  const update = (patch: Partial<PersistedOnboarding>) => {
    const current = get();
    const next = sanitize({ ...current, ...patch });
    persist(next);
    set(next);
  };

  return {
    ...load(),
    markDone: (id) => {
      const s = get();
      update({
        manualDone: Array.from(new Set([...s.manualDone, id])),
        skipped: s.skipped.filter((step) => step !== id),
      });
    },
    skipStep: (id) => {
      const s = get();
      update({ skipped: Array.from(new Set([...s.skipped, id])) });
    },
    skipAll: () => {
      update({ skipped: [...ONBOARDING_STEP_IDS] });
    },
    dismiss: () => {
      update({ dismissed: true, tourStep: null });
    },
    reopen: () => {
      update({ dismissed: false, skipped: [], tourStep: null });
    },
    setAppearanceTouched: (value) => {
      update({ appearanceTouched: value });
    },
    startTour: (step = 0) => {
      update({ tourStep: step, dismissed: false });
    },
    setTourStep: (step) => {
      update({ tourStep: step });
    },
    finishTour: () => {
      const s = get();
      update({
        tourStep: null,
        exploreDone: true,
        skipped: s.skipped.filter((step) => step !== "explore"),
      });
    },
    resetOnboarding: () => {
      update({ ...initialDefaults });
    },
  };
});
