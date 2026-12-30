import type { LayoutItem } from "react-grid-layout";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addWidgetToSnapshot,
  BREAKPOINT_IDS,
  breakpointForWidth,
  COLS,
  type DashboardSnapshot,
  defaultSnapshot,
  itemsOverlap,
  layoutsEqual,
  moveWidget,
  normalizeSnapshot,
  parseSnapshotJson,
  presetWidget,
  removeWidgetFromSnapshot,
  resizeWidget,
  STORAGE_KEY,
  storedSnapshotSchema,
  syncFromRglLayouts,
  useDashboard,
  WIDGET_KEYS,
  WIDGET_META,
} from "../src/store/dashboard";

function mustFind(items: LayoutItem[], id: string): LayoutItem {
  const found = items.find((it) => it.i === id);
  if (!found) throw new Error(`Missing layout item ${id}`);
  return found;
}

function expectValidInvariant(snapshot: DashboardSnapshot): void {
  expect(storedSnapshotSchema.safeParse(snapshot).success).toBe(true);
  expect(new Set(snapshot.hidden).size).toBe(snapshot.hidden.length);
  for (const key of snapshot.hidden) expect(WIDGET_KEYS).toContain(key);

  for (const bp of BREAKPOINT_IDS) {
    const items = snapshot.layouts[bp];
    const expectedVisible = WIDGET_KEYS.filter((k) => !snapshot.hidden.includes(k));
    expect(items.map((it) => it.i).sort()).toEqual([...expectedVisible].sort());

    for (const item of items) {
      const key = item.i as keyof typeof WIDGET_META;
      const meta = WIDGET_META[key];
      const cols = COLS[bp];
      expect(Number.isInteger(item.x)).toBe(true);
      expect(Number.isInteger(item.y)).toBe(true);
      expect(Number.isInteger(item.w)).toBe(true);
      expect(Number.isInteger(item.h)).toBe(true);
      expect(item.minW).toBe(Math.min(meta.minW, cols));
      expect(item.minH).toBe(meta.minH);
      expect(item.maxH).toBe(meta.maxH);
      expect(item.w).toBeGreaterThanOrEqual(item.minW ?? 0);
      expect(item.w).toBeLessThanOrEqual(cols);
      expect(item.h).toBeGreaterThanOrEqual(item.minH ?? 0);
      expect(item.h).toBeLessThanOrEqual(item.maxH ?? Number.POSITIVE_INFINITY);
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.x + item.w).toBeLessThanOrEqual(cols);
      expect(item.y).toBeGreaterThanOrEqual(0);
    }

    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i];
        const b = items[j];
        if (a && b) expect(itemsOverlap(a, b)).toBe(false);
      }
    }
  }
}

describe("dashboard layout model", () => {
  it("builds a non-overlapping default layout with exact locked positions and models hidden", () => {
    const defaults = defaultSnapshot();
    expectValidInvariant(defaults);
    expect(defaults.hidden).toEqual(["models"]);
    const byId = (bp: "lg" | "md" | "sm" | "xs", id: string) =>
      defaults.layouts[bp].find((it) => it.i === id);

    expect(byId("lg", "dispatch")).toMatchObject({ x: 0, y: 0, w: 12, h: 4 });
    expect(byId("lg", "active-work")).toMatchObject({ x: 0, y: 4, w: 7, h: 7 });
    expect(byId("lg", "attention")).toMatchObject({ x: 7, y: 4, w: 5, h: 4 });
    expect(byId("lg", "capacity")).toMatchObject({ x: 7, y: 8, w: 5, h: 3 });
    expect(byId("lg", "agents")).toMatchObject({ x: 0, y: 11, w: 4, h: 5 });
    expect(byId("lg", "providers")).toMatchObject({ x: 4, y: 11, w: 4, h: 5 });
    expect(byId("lg", "drafts")).toMatchObject({ x: 8, y: 11, w: 4, h: 5 });

    expect(byId("md", "dispatch")).toMatchObject({ x: 0, y: 0, w: 8, h: 4 });
    expect(byId("md", "active-work")).toMatchObject({ x: 0, y: 4, w: 8, h: 6 });
    expect(byId("md", "drafts")).toMatchObject({ x: 0, y: 19, w: 8, h: 4 });
  });

  it("normalizes overlapping, duplicate, unknown, and out-of-range items", () => {
    const messy = normalizeSnapshot({
      layouts: {
        lg: [
          { i: "attention", x: 99, y: -4, w: 1, h: 99 },
          { i: "attention", x: 0, y: 0, w: 5, h: 4 },
          { i: "agents", x: 1, y: 1, w: 3, h: 5 },
          { i: "not-a-widget", x: 0, y: 0, w: 3, h: 3 },
          { i: "models", x: 0, y: 0, w: 4, h: 5 },
        ],
        xs: [{ i: "dispatch", x: 5, y: 0, w: 9, h: 1 }],
      },
      hidden: ["models", "models", "drafts"],
    });
    expectValidInvariant(messy);
    expect(messy.hidden).toEqual(["models", "drafts"]);
    expect(messy.layouts.lg.some((it) => it.i === "not-a-widget")).toBe(false);
    expect(messy.layouts.lg.some((it) => it.i === "models")).toBe(false);
    expect(messy.layouts.lg.filter((it) => it.i === "attention")).toHaveLength(1);
    const attention = mustFind(messy.layouts.lg, "attention");
    expect(attention.w).toBe(WIDGET_META.attention.minW);
    expect(attention.h).toBe(WIDGET_META.attention.maxH);
    const xsDispatch = mustFind(messy.layouts.xs, "dispatch");
    expect(xsDispatch.w).toBe(4);
    expect(xsDispatch.h).toBe(WIDGET_META.dispatch.minH);
  });

  it("falls back to defaults for corrupt JSON or invalid schema", () => {
    expectValidInvariant(parseSnapshotJson(null));
    expectValidInvariant(parseSnapshotJson("{not json"));
    const invalidShape = parseSnapshotJson('{"hidden": "nope"}');
    expect(layoutsEqual(invalidShape.layouts, defaultSnapshot().layouts)).toBe(true);
    expect(invalidShape.hidden).toEqual(["models"]);
  });

  it("moves and resizes on one breakpoint without breaking invariants or touching other breakpoints", () => {
    let snap = defaultSnapshot();
    const lgBefore = snap.layouts.lg.map((it) => ({ ...it }));
    snap = moveWidget(snap, "active-work", "md", 3, -4);
    expectValidInvariant(snap);
    expect(snap.layouts.lg.map((it) => ({ ...it }))).toEqual(lgBefore);

    snap = resizeWidget(snap, "capacity", "md", 50, 50);
    expectValidInvariant(snap);
    const capacity = mustFind(snap.layouts.md, "capacity");
    expect(capacity.w).toBe(COLS.md);
    expect(capacity.h).toBe(WIDGET_META.capacity.maxH);

    snap = resizeWidget(snap, "capacity", "md", -50, -50);
    expectValidInvariant(snap);
    expect(mustFind(snap.layouts.md, "capacity").w).not.toBe(0);
  });

  it("applies size presets within metadata bounds", () => {
    let snap = defaultSnapshot();
    for (const preset of ["compact", "standard", "wide", "full"] as const) {
      snap = presetWidget(snap, "agents", "lg", preset);
      expectValidInvariant(snap);
      const item = mustFind(snap.layouts.lg, "agents");
      if (preset === "compact") expect(item.w).toBe(WIDGET_META.agents.minW);
      if (preset === "full") expect(item.w).toBe(COLS.lg);
    }
  });

  it("adds hidden widgets to every breakpoint and removes with compaction", () => {
    const initial = defaultSnapshot();
    const withModels = addWidgetToSnapshot(initial, "models");
    expectValidInvariant(withModels);
    expect(withModels.hidden).not.toContain("models");
    for (const bp of BREAKPOINT_IDS) {
      expect(withModels.layouts[bp].some((it) => it.i === "models")).toBe(true);
    }

    const removed = removeWidgetFromSnapshot(withModels, "active-work");
    expectValidInvariant(removed);
    expect(removed.hidden).toContain("active-work");
    for (const bp of BREAKPOINT_IDS) {
      expect(removed.layouts[bp].some((it) => it.i === "active-work")).toBe(false);
    }
  });

  it("syncs RGL layout callbacks without flagging unchanged geometry", () => {
    const initial = defaultSnapshot();
    const noop = syncFromRglLayouts({ lg: initial.layouts.lg }, initial);
    expect(noop).toBe(initial);

    const movedLg = initial.layouts.lg.map((it) =>
      it.i === "attention" ? { ...it, x: 0, y: 30 } : { ...it },
    );
    const synced = syncFromRglLayouts({ lg: movedLg }, initial);
    expect(synced).not.toBe(initial);
    expect(synced.layouts.lg.find((it) => it.i === "attention")).toMatchObject({ x: 0, y: 30 });
    expect(layoutsEqual(synced.layouts, initial.layouts)).toBe(false);
    const outOfBounds = syncFromRglLayouts(
      { lg: initial.layouts.lg.map((it) => ({ ...it, x: 50 })) },
      initial,
    );
    for (const item of outOfBounds.layouts.lg) {
      expect(item.x + item.w).toBeLessThanOrEqual(COLS.lg);
    }
  });

  it("maps container widths to locked breakpoints", () => {
    expect(breakpointForWidth(1200)).toBe("lg");
    expect(breakpointForWidth(980)).toBe("lg");
    expect(breakpointForWidth(979)).toBe("md");
    expect(breakpointForWidth(700)).toBe("md");
    expect(breakpointForWidth(699)).toBe("sm");
    expect(breakpointForWidth(480)).toBe("sm");
    expect(breakpointForWidth(479)).toBe("xs");
  });
});

describe("dashboard persistence store", () => {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists plain {layouts, hidden} JSON without a wrapper envelope", () => {
    const store = useDashboard.getState();
    const custom = moveWidget(defaultSnapshot(), "agents", "lg", 2, 0);
    const saved = store.save(custom);
    expectValidInvariant(saved);

    const raw = memory.get(STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw ?? "");
    expect(Object.keys(parsed).sort()).toEqual(["hidden", "layouts"]);
    expect(parsed.state).toBeUndefined();
    expect(storedSnapshotSchema.safeParse(parsed).success).toBe(true);

    const hiddenPrev = useDashboard.getState().hideNow("providers");
    expect(useDashboard.getState().saved.hidden).toContain("providers");
    useDashboard.getState().restoreSaved(hiddenPrev);
    expect(useDashboard.getState().saved.hidden).not.toContain("providers");
    expect(parseSnapshotJson(memory.get(STORAGE_KEY) ?? null).hidden).not.toContain("providers");
  });
});
