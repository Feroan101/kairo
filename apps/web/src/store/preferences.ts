import { create } from "zustand";

interface PreferencesState {
  showCapabilities: boolean;
  compactEvents: boolean;
  defaultMode: "automatic" | "manual";
  sidebarCollapsed: boolean;
  setShowCapabilities: (value: boolean) => void;
  setCompactEvents: (value: boolean) => void;
  setDefaultMode: (value: "automatic" | "manual") => void;
  setSidebarCollapsed: (value: boolean) => void;
}

const key = "kairo.preferences";
type PersistedPreferences = Pick<
  PreferencesState,
  "showCapabilities" | "compactEvents" | "defaultMode" | "sidebarCollapsed"
>;

const defaults: PersistedPreferences = {
  showCapabilities: true,
  compactEvents: false,
  defaultMode: "automatic",
  sidebarCollapsed: false,
};

function load(): PersistedPreferences {
  try {
    return {
      ...defaults,
      ...(JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<PersistedPreferences>),
    };
  } catch {
    return defaults;
  }
}

function persist(next: PersistedPreferences) {
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // storage unavailable: keep in-memory preference working
  }
}

export const usePreferences = create<PreferencesState>((set, get) => {
  const update = (patch: Partial<PersistedPreferences>) => {
    const current = get();
    const next: PersistedPreferences = {
      showCapabilities: patch.showCapabilities ?? current.showCapabilities,
      compactEvents: patch.compactEvents ?? current.compactEvents,
      defaultMode: patch.defaultMode ?? current.defaultMode,
      sidebarCollapsed: patch.sidebarCollapsed ?? current.sidebarCollapsed,
    };
    persist(next);
    set(patch);
  };

  return {
    ...load(),
    setShowCapabilities: (showCapabilities) => update({ showCapabilities }),
    setCompactEvents: (compactEvents) => update({ compactEvents }),
    setDefaultMode: (defaultMode) => update({ defaultMode }),
    setSidebarCollapsed: (sidebarCollapsed) => update({ sidebarCollapsed }),
  };
});
