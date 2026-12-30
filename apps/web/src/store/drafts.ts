import { create } from "zustand";

export type Draft = { id: string; task: string; updatedAt: string; title: string };

interface DraftState {
  drafts: Draft[];
  save: (task: string) => void;
  remove: (id: string) => void;
  restore: (draft: Draft) => void;
}

const key = "kairo.drafts";
function load(): Draft[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Draft[]) : [];
  } catch {
    return [];
  }
}
function persist(drafts: Draft[]) {
  localStorage.setItem(key, JSON.stringify(drafts.slice(0, 30)));
}

export const useDrafts = create<DraftState>((set, get) => ({
  drafts: load(),
  save: (task) => {
    const trimmed = task.trim();
    if (!trimmed) return;
    const title = trimmed.split(/\s+/).slice(0, 8).join(" ").slice(0, 60);
    const existing = get().drafts.find((d) => d.task.trim() === trimmed);
    const next: Draft[] = existing
      ? [
          { ...existing, updatedAt: new Date().toISOString(), title },
          ...get().drafts.filter((d) => d.id !== existing.id),
        ]
      : [
          { id: crypto.randomUUID(), task: trimmed, title, updatedAt: new Date().toISOString() },
          ...get().drafts,
        ];
    persist(next);
    set({ drafts: next });
  },
  remove: (id) => {
    const next = get().drafts.filter((d) => d.id !== id);
    persist(next);
    set({ drafts: next });
  },
  restore: (draft) => {
    if (!draft || typeof draft.id !== "string" || typeof draft.task !== "string") return;
    const next = [draft, ...get().drafts.filter((d) => d.id !== draft.id && d.task !== draft.task)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 30);
    persist(next);
    set({ drafts: next });
  },
}));
