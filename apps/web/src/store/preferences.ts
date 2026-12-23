import { create } from "zustand";

interface PreferencesState {
  showCapabilities: boolean;
  compactEvents: boolean;
  defaultMode: "automatic" | "manual";
  setShowCapabilities: (value: boolean) => void;
  setCompactEvents: (value: boolean) => void;
  setDefaultMode: (value: "automatic" | "manual") => void;
}

const key = "kairo.preferences";
const defaults: Omit<
  PreferencesState,
  "setShowCapabilities" | "setCompactEvents" | "setDefaultMode"
> = {
  showCapabilities: true,
  compactEvents: false,
  defaultMode: "automatic",
};

function load() {
  try {
    return {
      ...defaults,
      ...(JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<typeof defaults>),
    };
  } catch {
    return defaults;
  }
}

function persist(state: Partial<typeof defaults>) {
  localStorage.setItem(key, JSON.stringify(state));
}

export const usePreferences = create<PreferencesState>((set) => ({
  ...load(),
  setShowCapabilities: (showCapabilities) => {
    persist({
      showCapabilities,
      compactEvents: usePreferences.getState().compactEvents,
      defaultMode: usePreferences.getState().defaultMode,
    });
    set({ showCapabilities });
  },
  setCompactEvents: (compactEvents) => {
    persist({
      showCapabilities: usePreferences.getState().showCapabilities,
      compactEvents,
      defaultMode: usePreferences.getState().defaultMode,
    });
    set({ compactEvents });
  },
  setDefaultMode: (defaultMode) => {
    persist({
      showCapabilities: usePreferences.getState().showCapabilities,
      compactEvents: usePreferences.getState().compactEvents,
      defaultMode,
    });
    set({ defaultMode });
  },
}));
