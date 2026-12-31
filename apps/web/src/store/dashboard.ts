import type { Layout, LayoutItem } from "react-grid-layout";
import { z } from "zod";
import { create } from "zustand";

export type WidgetKey =
  | "dispatch"
  | "active-work"
  | "attention"
  | "capacity"
  | "agents"
  | "providers"
  | "drafts"
  | "models";

export type Breakpoint = "lg" | "md" | "sm" | "xs";
export type LayoutMap = Record<Breakpoint, LayoutItem[]>;

export interface DashboardSnapshot {
  layouts: LayoutMap;
  hidden: WidgetKey[];
}

export type SizePreset = "compact" | "standard" | "wide" | "full";

export const STORAGE_KEY = "kairo.dashboard.v1";
export const WIDGET_KEYS: readonly WidgetKey[] = [
  "dispatch",
  "active-work",
  "attention",
  "capacity",
  "agents",
  "providers",
  "drafts",
  "models",
];
export const BREAKPOINT_IDS: readonly Breakpoint[] = ["lg", "md", "sm", "xs"];
export const BREAKPOINTS: Record<Breakpoint, number> = { lg: 980, md: 700, sm: 480, xs: 0 };
export const COLS: Record<Breakpoint, number> = { lg: 12, md: 8, sm: 4, xs: 4 };
export const ROW_HEIGHT = 72;
export const GRID_MARGINS: Record<Breakpoint, readonly [number, number]> = {
  lg: [12, 12],
  md: [12, 12],
  sm: [10, 10],
  xs: [10, 10],
};
export const DEFAULT_HIDDEN: readonly WidgetKey[] = ["models"];

export const WIDGET_META: Record<
  WidgetKey,
  { title: string; minW: number; minH: number; maxH: number; defaultW: number; defaultH: number }
> = {
  dispatch: { title: "Task dispatch", minW: 4, minH: 3, maxH: 10, defaultW: 12, defaultH: 4 },
  "active-work": { title: "Active work", minW: 4, minH: 4, maxH: 16, defaultW: 7, defaultH: 7 },
  attention: { title: "Needs attention", minW: 3, minH: 3, maxH: 14, defaultW: 5, defaultH: 4 },
  capacity: { title: "Worker capacity", minW: 3, minH: 3, maxH: 10, defaultW: 5, defaultH: 3 },
  agents: { title: "Agents", minW: 3, minH: 4, maxH: 12, defaultW: 4, defaultH: 5 },
  providers: { title: "Model providers", minW: 3, minH: 4, maxH: 12, defaultW: 4, defaultH: 5 },
  drafts: { title: "Drafts", minW: 3, minH: 3, maxH: 10, defaultW: 4, defaultH: 4 },
  models: { title: "Models", minW: 3, minH: 4, maxH: 12, defaultW: 4, defaultH: 5 },
};

const DEFAULT_GEOMETRY: Record<
  Breakpoint,
  Array<{ i: WidgetKey; x: number; y: number; w: number; h: number }>
> = {
  lg: [
    { i: "dispatch", x: 0, y: 0, w: 12, h: 4 },
    { i: "active-work", x: 0, y: 4, w: 7, h: 7 },
    { i: "attention", x: 7, y: 4, w: 5, h: 4 },
    { i: "capacity", x: 7, y: 8, w: 5, h: 3 },
    { i: "agents", x: 0, y: 11, w: 4, h: 5 },
    { i: "providers", x: 4, y: 11, w: 4, h: 5 },
    { i: "drafts", x: 8, y: 11, w: 4, h: 5 },
  ],
  md: [
    { i: "dispatch", x: 0, y: 0, w: 8, h: 4 },
    { i: "active-work", x: 0, y: 4, w: 8, h: 6 },
    { i: "attention", x: 0, y: 10, w: 4, h: 4 },
    { i: "capacity", x: 4, y: 10, w: 4, h: 4 },
    { i: "agents", x: 0, y: 14, w: 4, h: 5 },
    { i: "providers", x: 4, y: 14, w: 4, h: 5 },
    { i: "drafts", x: 0, y: 19, w: 8, h: 4 },
  ],
  sm: [
    { i: "dispatch", x: 0, y: 0, w: 4, h: 6 },
    { i: "active-work", x: 0, y: 6, w: 4, h: 7 },
    { i: "attention", x: 0, y: 13, w: 4, h: 4 },
    { i: "capacity", x: 0, y: 17, w: 4, h: 3 },
    { i: "agents", x: 0, y: 20, w: 4, h: 5 },
    { i: "providers", x: 0, y: 25, w: 4, h: 5 },
    { i: "drafts", x: 0, y: 30, w: 4, h: 4 },
  ],
  xs: [
    { i: "dispatch", x: 0, y: 0, w: 4, h: 8 },
    { i: "active-work", x: 0, y: 8, w: 4, h: 7 },
    { i: "attention", x: 0, y: 15, w: 4, h: 4 },
    { i: "capacity", x: 0, y: 19, w: 4, h: 3 },
    { i: "agents", x: 0, y: 22, w: 4, h: 5 },
    { i: "providers", x: 0, y: 27, w: 4, h: 5 },
    { i: "drafts", x: 0, y: 32, w: 4, h: 4 },
  ],
};

const widgetKeySchema = z.enum([
  "dispatch",
  "active-work",
  "attention",
  "capacity",
  "agents",
  "providers",
  "drafts",
  "models",
]);

const layoutItemSchema = z.object({
  i: z.string(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});

export const storedSnapshotSchema = z.object({
  layouts: z.record(z.string(), z.array(layoutItemSchema)),
  hidden: z.array(widgetKeySchema),
});

export function isWidgetKey(value: unknown): value is WidgetKey {
  return typeof value === "string" && (WIDGET_KEYS as readonly string[]).includes(value);
}

export function breakpointForWidth(width: number): Breakpoint {
  if (width >= BREAKPOINTS.lg) return "lg";
  if (width >= BREAKPOINTS.md) return "md";
  if (width >= BREAKPOINTS.sm) return "sm";
  return "xs";
}

export function defaultWidthFor(key: WidgetKey, bp: Breakpoint): number {
  const cols = COLS[bp];
  if (bp === "lg") return Math.min(cols, WIDGET_META[key].defaultW);
  if (bp === "md") {
    return Math.min(
      cols,
      Math.max(WIDGET_META[key].minW, Math.round((WIDGET_META[key].defaultW * 8) / 12)),
    );
  }
  return cols;
}

export function itemsOverlap(a: LayoutItem, b: LayoutItem): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function bottomOf(items: readonly LayoutItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.y + item.h), 0);
}

function byPosition(a: LayoutItem, b: LayoutItem): number {
  if (a.y !== b.y) return a.y - b.y;
  if (a.x !== b.x) return a.x - b.x;
  return a.i.localeCompare(b.i);
}

export function clampItemGeometry(
  key: WidgetKey,
  x: number,
  y: number,
  w: number,
  h: number,
  bp: Breakpoint,
): LayoutItem {
  const meta = WIDGET_META[key];
  const cols = COLS[bp];
  const minW = Math.min(meta.minW, cols);
  const minH = meta.minH;
  const maxH = meta.maxH;
  const rawW = Number.isFinite(w) ? Math.round(w) : minW;
  const rawH = Number.isFinite(h) ? Math.round(h) : minH;
  const rawX = Number.isFinite(x) ? Math.round(x) : 0;
  const rawY = Number.isFinite(y) ? Math.round(y) : 0;
  const width = Math.min(Math.max(rawW, minW), cols);
  const height = Math.min(Math.max(rawH, minH), maxH);
  const left = Math.min(Math.max(rawX, 0), Math.max(0, cols - width));
  const top = Math.max(rawY, 0);
  return { i: key, x: left, y: top, w: width, h: height, minW, minH, maxH };
}

export function packNonOverlapping(items: readonly LayoutItem[], cols: number): LayoutItem[] {
  const ordered = [...items].sort(byPosition);
  const pushed: LayoutItem[] = [];
  for (const item of ordered) {
    const w = Math.min(Math.max(Math.round(item.w), 1), cols);
    const x = Math.min(Math.max(Math.round(item.x), 0), Math.max(0, cols - w));
    const candidate = { ...item, x, w, y: Math.max(0, Math.round(item.y)) };
    let guard = 0;
    while (pushed.some((placed) => itemsOverlap(placed, candidate)) && guard < 10_000) {
      candidate.y += 1;
      guard += 1;
    }
    pushed.push(candidate);
  }
  pushed.sort(byPosition);
  const compacted: LayoutItem[] = [];
  for (const item of pushed) {
    const candidate = { ...item };
    while (candidate.y > 0) {
      const probe = { ...candidate, y: candidate.y - 1 };
      if (compacted.some((placed) => itemsOverlap(placed, probe))) break;
      candidate.y -= 1;
    }
    compacted.push(candidate);
  }
  return compacted.sort(byPosition);
}

export function cloneLayoutMap(layouts: LayoutMap): LayoutMap {
  return {
    lg: layouts.lg.map((it) => ({ ...it })),
    md: layouts.md.map((it) => ({ ...it })),
    sm: layouts.sm.map((it) => ({ ...it })),
    xs: layouts.xs.map((it) => ({ ...it })),
  };
}

function sameItem(a: LayoutItem, b: LayoutItem): boolean {
  return a.i === b.i && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

export function layoutsEqual(a: LayoutMap, b: LayoutMap): boolean {
  for (const bp of BREAKPOINT_IDS) {
    const left = [...a[bp]].sort((x, y) => x.i.localeCompare(y.i));
    const right = [...b[bp]].sort((x, y) => x.i.localeCompare(y.i));
    if (left.length !== right.length) return false;
    if (
      left.some((item, idx) => {
        const other = right[idx];
        return !other || !sameItem(item, other);
      })
    ) {
      return false;
    }
  }
  return true;
}

function repackForBreakpoint(layouts: LayoutMap, bp: Breakpoint, items: LayoutItem[]): LayoutMap {
  return {
    ...layouts,
    [bp]: packNonOverlapping(items, COLS[bp]),
  };
}

export function normalizeSnapshot(input: unknown): DashboardSnapshot {
  const parsed = storedSnapshotSchema.safeParse(input);
  if (!parsed.success) return defaultSnapshot();

  const hidden: WidgetKey[] = [];
  for (const key of parsed.data.hidden) {
    if (!hidden.includes(key)) hidden.push(key);
  }
  const hiddenSet = new Set<WidgetKey>(hidden);

  const layouts = {
    lg: [] as LayoutItem[],
    md: [] as LayoutItem[],
    sm: [] as LayoutItem[],
    xs: [] as LayoutItem[],
  };

  for (const bp of BREAKPOINT_IDS) {
    const seen = new Set<WidgetKey>();
    const candidates: LayoutItem[] = [];
    const storedItems = parsed.data.layouts[bp] ?? [];
    for (const raw of storedItems) {
      if (!isWidgetKey(raw.i)) continue;
      if (hiddenSet.has(raw.i) || seen.has(raw.i)) continue;
      seen.add(raw.i);
      candidates.push(clampItemGeometry(raw.i, raw.x, raw.y, raw.w, raw.h, bp));
    }
    for (const key of WIDGET_KEYS) {
      if (hiddenSet.has(key) || seen.has(key)) continue;
      const meta = WIDGET_META[key];
      const width = defaultWidthFor(key, bp);
      const appended = clampItemGeometry(key, 0, bottomOf(candidates), width, meta.defaultH, bp);
      candidates.push(appended);
      seen.add(key);
    }
    layouts[bp] = packNonOverlapping(candidates, COLS[bp]);
  }

  return { layouts, hidden };
}

export function defaultSnapshot(): DashboardSnapshot {
  return normalizeSnapshot({
    layouts: Object.fromEntries(
      BREAKPOINT_IDS.map((bp) => [bp, DEFAULT_GEOMETRY[bp].map((it) => ({ ...it }))]),
    ),
    hidden: [...DEFAULT_HIDDEN],
  });
}

export function moveWidget(
  snapshot: DashboardSnapshot,
  key: WidgetKey,
  bp: Breakpoint,
  dx: number,
  dy: number,
): DashboardSnapshot {
  const current = snapshot.layouts[bp];
  const target = current.find((it) => it.i === key);
  if (!target) return snapshot;
  const items = current.map((it) =>
    it.i === key
      ? clampItemGeometry(key, target.x + dx, target.y + dy, target.w, target.h, bp)
      : { ...it },
  );
  const next = packNonOverlapping(items, COLS[bp]);
  if (
    next.every((it, idx) => sameItem(it, current[idx] ?? { i: "", x: -1, y: -1, w: -1, h: -1 }))
  ) {
    return snapshot;
  }
  return {
    layouts: repackForBreakpoint(snapshot.layouts, bp, items),
    hidden: [...snapshot.hidden],
  };
}

export function resizeWidget(
  snapshot: DashboardSnapshot,
  key: WidgetKey,
  bp: Breakpoint,
  dw: number,
  dh: number,
): DashboardSnapshot {
  const current = snapshot.layouts[bp];
  const target = current.find((it) => it.i === key);
  if (!target) return snapshot;
  const cols = COLS[bp];
  const minW = Math.min(WIDGET_META[key].minW, cols);
  const nextW = Math.min(Math.max(target.w + dw, minW), cols);
  const nextX = Math.min(target.x, Math.max(0, cols - nextW));
  const nextH = Math.min(Math.max(target.h + dh, WIDGET_META[key].minH), WIDGET_META[key].maxH);
  const items = current.map((it) =>
    it.i === key ? clampItemGeometry(key, nextX, it.y, nextW, nextH, bp) : { ...it },
  );
  return {
    layouts: repackForBreakpoint(snapshot.layouts, bp, items),
    hidden: [...snapshot.hidden],
  };
}

export function presetWidget(
  snapshot: DashboardSnapshot,
  key: WidgetKey,
  bp: Breakpoint,
  preset: SizePreset,
): DashboardSnapshot {
  const target = snapshot.layouts[bp].find((it) => it.i === key);
  if (!target) return snapshot;
  const cols = COLS[bp];
  const meta = WIDGET_META[key];
  const minW = Math.min(meta.minW, cols);
  let w = target.w;
  let h = target.h;
  if (preset === "compact") {
    w = minW;
    h = meta.minH;
  } else if (preset === "standard") {
    w = Math.min(Math.max(defaultWidthFor(key, bp), minW), cols);
    h = Math.min(Math.max(meta.defaultH, meta.minH), meta.maxH);
  } else if (preset === "wide") {
    const wideCols = cols >= 12 ? 8 : cols >= 8 ? 6 : cols;
    w = Math.min(Math.max(wideCols, minW), cols);
    h = Math.min(Math.max(meta.defaultH, meta.minH), meta.maxH);
  } else {
    w = cols;
    h = Math.min(Math.max(meta.defaultH, meta.minH), meta.maxH);
  }
  const x = Math.min(target.x, Math.max(0, cols - w));
  const items = snapshot.layouts[bp].map((it) =>
    it.i === key ? clampItemGeometry(key, x, it.y, w, h, bp) : { ...it },
  );
  return {
    layouts: repackForBreakpoint(snapshot.layouts, bp, items),
    hidden: [...snapshot.hidden],
  };
}

export function addWidgetToSnapshot(
  snapshot: DashboardSnapshot,
  key: WidgetKey,
): DashboardSnapshot {
  if (!snapshot.hidden.includes(key)) return snapshot;
  const nextHidden = snapshot.hidden.filter((k) => k !== key);
  const nextLayouts: LayoutMap = { ...snapshot.layouts };
  for (const bp of BREAKPOINT_IDS) {
    const current = snapshot.layouts[bp];
    const item = clampItemGeometry(
      key,
      0,
      bottomOf(current),
      defaultWidthFor(key, bp),
      WIDGET_META[key].defaultH,
      bp,
    );
    nextLayouts[bp] = packNonOverlapping([...current.map((it) => ({ ...it })), item], COLS[bp]);
  }
  return { layouts: nextLayouts, hidden: nextHidden };
}

export function removeWidgetFromSnapshot(
  snapshot: DashboardSnapshot,
  key: WidgetKey,
): DashboardSnapshot {
  const nextHidden = snapshot.hidden.includes(key)
    ? [...snapshot.hidden]
    : [...snapshot.hidden, key];
  const nextLayouts: LayoutMap = { ...snapshot.layouts };
  for (const bp of BREAKPOINT_IDS) {
    const remaining = snapshot.layouts[bp].filter((it) => it.i !== key).map((it) => ({ ...it }));
    nextLayouts[bp] = packNonOverlapping(remaining, COLS[bp]);
  }
  return { layouts: nextLayouts, hidden: nextHidden };
}

export function syncFromRglLayouts(
  rglLayouts: Partial<Record<Breakpoint, Layout>>,
  current: DashboardSnapshot,
): DashboardSnapshot {
  let changed = false;
  const nextLayouts: LayoutMap = { ...current.layouts };
  for (const bp of BREAKPOINT_IDS) {
    const incoming = rglLayouts[bp];
    if (!Array.isArray(incoming) || incoming.length === 0) continue;
    const byId = new Map(incoming.map((item) => [item.i, item]));
    const merged: LayoutItem[] = [];
    for (const existing of current.layouts[bp]) {
      const found = byId.get(existing.i);
      if (!found || !isWidgetKey(existing.i)) {
        merged.push({ ...existing });
        continue;
      }
      const clamped = clampItemGeometry(existing.i, found.x, found.y, found.w, found.h, bp);
      if (!sameItem(clamped, existing)) changed = true;
      merged.push(clamped);
    }
    nextLayouts[bp] = merged;
  }
  if (!changed) return current;
  return { layouts: nextLayouts, hidden: [...current.hidden] };
}

export function parseSnapshotJson(rawJson: string | null): DashboardSnapshot {
  if (!rawJson) return defaultSnapshot();
  try {
    return normalizeSnapshot(JSON.parse(rawJson));
  } catch {
    return defaultSnapshot();
  }
}

function loadSnapshot(): DashboardSnapshot {
  try {
    if (typeof globalThis.localStorage === "undefined") return defaultSnapshot();
    return parseSnapshotJson(globalThis.localStorage.getItem(STORAGE_KEY));
  } catch {
    return defaultSnapshot();
  }
}

function persistSnapshot(snapshot: DashboardSnapshot): void {
  try {
    if (typeof globalThis.localStorage === "undefined") return;
    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ layouts: snapshot.layouts, hidden: snapshot.hidden }),
    );
  } catch {
    // Storage may be full or blocked; in-memory state remains usable.
  }
}

interface DashboardStore {
  saved: DashboardSnapshot;
  save: (snapshot: DashboardSnapshot) => DashboardSnapshot;
  hideNow: (key: WidgetKey) => DashboardSnapshot;
  restoreSaved: (snapshot: DashboardSnapshot) => void;
}

export const useDashboard = create<DashboardStore>((set, get) => ({
  saved: loadSnapshot(),
  save: (snapshot) => {
    const next = normalizeSnapshot(snapshot);
    persistSnapshot(next);
    set({ saved: next });
    return next;
  },
  hideNow: (key) => {
    const previous = get().saved;
    const next = normalizeSnapshot(removeWidgetFromSnapshot(previous, key));
    persistSnapshot(next);
    set({ saved: next });
    return previous;
  },
  restoreSaved: (snapshot) => {
    const next = normalizeSnapshot(snapshot);
    persistSnapshot(next);
    set({ saved: next });
  },
}));
