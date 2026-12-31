import { z } from "zod";
import { create } from "zustand";
import { useOnboarding } from "./onboarding";

function markAppearanceTouched() {
  useOnboarding.getState().setAppearanceTouched(true);
}

export type Theme = "obsidian" | "marble";
export type AccentKey =
  | "teal"
  | "red"
  | "blue"
  | "green"
  | "yellow"
  | "orange"
  | "purple"
  | "pink"
  | "neutral";

export const ACCENT_KEYS: readonly AccentKey[] = [
  "teal",
  "blue",
  "green",
  "yellow",
  "orange",
  "red",
  "purple",
  "pink",
  "neutral",
];

export const ACCENTS: Array<{ key: AccentKey; label: string }> = [
  { key: "teal", label: "Teal" },
  { key: "blue", label: "Blue" },
  { key: "green", label: "Green" },
  { key: "yellow", label: "Yellow" },
  { key: "orange", label: "Orange" },
  { key: "red", label: "Red" },
  { key: "purple", label: "Purple" },
  { key: "pink", label: "Pink" },
  { key: "neutral", label: "Neutral" },
];

export const ACCENT_SWATCH_HEX: Record<AccentKey, { obsidian: string; marble: string }> = {
  teal: { obsidian: "#5EEAD4", marble: "#0F766E" },
  red: { obsidian: "#FCA5A5", marble: "#DC2626" },
  blue: { obsidian: "#93C5FD", marble: "#2563EB" },
  green: { obsidian: "#86EFAC", marble: "#15803D" },
  yellow: { obsidian: "#FDE047", marble: "#CA8A04" },
  orange: { obsidian: "#FDBA74", marble: "#EA580C" },
  purple: { obsidian: "#C4B5FD", marble: "#7C3AED" },
  pink: { obsidian: "#F9A8D4", marble: "#D72675" },
  neutral: { obsidian: "#F3F3F0", marble: "#272624" },
};

export const THEME_META_COLOR: Record<Theme, string> = {
  obsidian: "#08090A",
  marble: "#F5F4F0",
};

export const DEFAULT_THEME: Theme = "obsidian";
export const DEFAULT_ACCENT: AccentKey = "teal";
const STORAGE_KEY = "kairo.appearance.v1";

const storedSchema = z.object({
  theme: z.enum(["obsidian", "marble"]),
  accent: z.enum(["teal", "blue", "green", "yellow", "orange", "red", "purple", "pink", "neutral"]),
});

function loadStored(): { theme: Theme; accent: AccentKey } {
  try {
    const parsed = storedSchema.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through to defaults
  }
  return { theme: DEFAULT_THEME, accent: DEFAULT_ACCENT };
}

function applyToDocument(theme: Theme, accent: AccentKey) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = accent;
  root.style.colorScheme = theme === "marble" ? "light" : "dark";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_META_COLOR[theme]);
}

function persist(theme: Theme, accent: AccentKey) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme, accent }));
  } catch {
    // storage unavailable: keep in-memory state working
  }
}

interface AppearanceState {
  theme: Theme;
  accent: AccentKey;
  previewTheme: Theme | null;
  previewAccent: AccentKey | null;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  preview: (patch: { theme?: Theme | null; accent?: AccentKey | null }) => void;
  applyPreview: () => void;
  applyAccent: (accent?: AccentKey) => void;
  discardPreview: () => void;
  resetAccent: () => void;
}

export const useAppearance = create<AppearanceState>((set, get) => {
  const initial = loadStored();
  const syncDom = () => {
    const s = get();
    applyToDocument(s.previewTheme ?? s.theme, s.previewAccent ?? s.accent);
  };

  return {
    ...initial,
    previewTheme: null,
    previewAccent: null,
    setTheme: (theme) => {
      const { accent } = get();
      persist(theme, accent);
      set({ theme, previewTheme: null });
      syncDom();
      markAppearanceTouched();
    },
    toggleTheme: () => {
      const { theme, accent } = get();
      const next = theme === "obsidian" ? "marble" : "obsidian";
      persist(next, accent);
      set({ theme: next, previewTheme: null });
      syncDom();
      markAppearanceTouched();
    },
    preview: (patch) => {
      set({
        previewTheme: patch.theme === undefined ? get().previewTheme : patch.theme,
        previewAccent: patch.accent === undefined ? get().previewAccent : patch.accent,
      });
      syncDom();
      markAppearanceTouched();
    },
    applyPreview: () => {
      const s = get();
      const theme = s.previewTheme ?? s.theme;
      const accent = s.previewAccent ?? s.accent;
      persist(theme, accent);
      set({ theme, accent, previewTheme: null, previewAccent: null });
      syncDom();
      markAppearanceTouched();
    },
    applyAccent: (explicit) => {
      const s = get();
      const accent = explicit ?? s.previewAccent ?? s.accent;
      persist(s.theme, accent);
      set({ accent, previewAccent: null });
      syncDom();
      markAppearanceTouched();
    },
    discardPreview: () => {
      set({ previewTheme: null, previewAccent: null });
      syncDom();
    },
    resetAccent: () => {
      const { theme } = get();
      persist(theme, DEFAULT_ACCENT);
      set({ accent: DEFAULT_ACCENT, previewAccent: null });
      syncDom();
      markAppearanceTouched();
    },
  };
});
