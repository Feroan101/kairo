import {
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  DotsSixVertical,
  EyeSlash,
  Plus,
  Trash,
  X,
} from "@phosphor-icons/react";
import { type ComponentType, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Layout, LayoutItem, ResizeHandleAxis, ResponsiveLayouts } from "react-grid-layout";
import { Responsive, useContainerWidth, verticalCompactor } from "react-grid-layout";
import {
  addWidgetToSnapshot,
  BREAKPOINTS,
  type Breakpoint,
  breakpointForWidth,
  COLS,
  cloneLayoutMap,
  type DashboardSnapshot,
  defaultSnapshot,
  GRID_MARGINS,
  layoutsEqual,
  moveWidget,
  presetWidget,
  ROW_HEIGHT,
  removeWidgetFromSnapshot,
  resizeWidget,
  type SizePreset,
  syncFromRglLayouts,
  useDashboard,
  WIDGET_KEYS,
  WIDGET_META,
  type WidgetKey,
} from "../../store/dashboard";
import { buttonClass } from "../ui";
import { UndoToastProvider, useUndoToast } from "./UndoToast";
import {
  ActiveWorkWidget,
  AgentsWidget,
  AttentionWidget,
  CapacityWidget,
  DispatchWidget,
  DraftsWidget,
  ModelsWidget,
  ProvidersWidget,
} from "./widgets";

const WIDGET_COMPONENTS: Record<WidgetKey, ComponentType<{ orgId: string }>> = {
  dispatch: DispatchWidget,
  "active-work": ActiveWorkWidget,
  attention: AttentionWidget,
  capacity: CapacityWidget,
  agents: AgentsWidget,
  providers: ProvidersWidget,
  drafts: DraftsWidget,
  models: ModelsWidget,
};

const GRID_BREAKPOINTS: Record<string, number> = { ...BREAKPOINTS };
const GRID_COLS: Record<string, number> = { ...COLS };
const GRID_MARGIN_MAP: Record<string, readonly [number, number]> = { ...GRID_MARGINS };
const CONTAINER_PADDING: readonly [number, number] = [0, 0];
const WIDE_HANDLES: ResizeHandleAxis[] = ["se", "s", "e"];
const SMALL_HANDLES: ResizeHandleAxis[] = ["s"];

function snapshotEquals(a: DashboardSnapshot, b: DashboardSnapshot): boolean {
  const sameHidden =
    a.hidden.length === b.hidden.length && a.hidden.every((key) => b.hidden.includes(key));
  return sameHidden && layoutsEqual(a.layouts, b.layouts);
}

function copySnapshot(snapshot: DashboardSnapshot): DashboardSnapshot {
  return {
    layouts: cloneLayoutMap(snapshot.layouts),
    hidden: [...snapshot.hidden],
  };
}

function itemChanged(a: LayoutItem | undefined, b: LayoutItem | undefined): boolean {
  if (!a || !b) return a !== b;
  return a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h;
}

interface WidgetCardProps {
  id: WidgetKey;
  orgId: string;
  editing: boolean;
  item: LayoutItem;
  onMove: (key: WidgetKey, dx: number, dy: number) => void;
  onResize: (key: WidgetKey, dw: number, dh: number) => void;
  onPreset: (key: WidgetKey, preset: SizePreset) => void;
  onRemoveDraft: (key: WidgetKey) => void;
  onHideNow: (key: WidgetKey) => void;
}

function WidgetCard({
  id,
  orgId,
  editing,
  item,
  onMove,
  onResize,
  onPreset,
  onRemoveDraft,
  onHideNow,
}: WidgetCardProps) {
  const meta = WIDGET_META[id];
  const title = meta.title;
  const headingId = useId();
  const Body = WIDGET_COMPONENTS[id];

  return (
    <section
      data-widget={id}
      data-w={item.w}
      data-h={item.h}
      aria-labelledby={headingId}
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-line bg-surface"
    >
      <div className="shrink-0 flex flex-wrap items-center gap-1.5 border-b border-line px-2 py-1.5">
        {editing && (
          <span
            className="kairo-drag-handle inline-flex h-7 w-6 shrink-0 items-center justify-center rounded-sm text-text2 hover:text-text"
            aria-hidden="true"
            title={`Drag ${title} to move`}
          >
            <DotsSixVertical size={16} />
          </span>
        )}
        <h2 id={headingId} className="min-w-0 truncate text-sm font-medium text-text">
          {title}
        </h2>
        {editing && (
          <span className="shrink-0 font-mono text-xs text-text2 tabular-nums">
            {item.w}×{item.h}
          </span>
        )}

        {editing ? (
          <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label={`Move ${title} left`}
                onClick={() => onMove(id, -1, 0)}
                className="icon-btn inline-flex h-7 w-7 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
              >
                <CaretLeft size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`Move ${title} right`}
                onClick={() => onMove(id, 1, 0)}
                className="icon-btn inline-flex h-7 w-7 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
              >
                <CaretRight size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`Move ${title} up`}
                onClick={() => onMove(id, 0, -1)}
                className="icon-btn inline-flex h-7 w-7 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
              >
                <CaretUp size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`Move ${title} down`}
                onClick={() => onMove(id, 0, 1)}
                className="icon-btn inline-flex h-7 w-7 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
              >
                <CaretDown size={14} aria-hidden="true" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-0.5">
              <button
                type="button"
                aria-label={`Resize ${title} wider`}
                onClick={() => onResize(id, 1, 0)}
                className="min-h-7 rounded-sm border border-line bg-surface px-1.5 text-xs text-text2 hover:bg-surface2 hover:text-text"
              >
                Wider
              </button>
              <button
                type="button"
                aria-label={`Resize ${title} narrower`}
                onClick={() => onResize(id, -1, 0)}
                className="min-h-7 rounded-sm border border-line bg-surface px-1.5 text-xs text-text2 hover:bg-surface2 hover:text-text"
              >
                Narrower
              </button>
              <button
                type="button"
                aria-label={`Resize ${title} taller`}
                onClick={() => onResize(id, 0, 1)}
                className="min-h-7 rounded-sm border border-line bg-surface px-1.5 text-xs text-text2 hover:bg-surface2 hover:text-text"
              >
                Taller
              </button>
              <button
                type="button"
                aria-label={`Resize ${title} shorter`}
                onClick={() => onResize(id, 0, -1)}
                className="min-h-7 rounded-sm border border-line bg-surface px-1.5 text-xs text-text2 hover:bg-surface2 hover:text-text"
              >
                Shorter
              </button>
            </div>
            <select
              aria-label={`Size preset for ${title}`}
              value=""
              onChange={(e) => {
                const value = e.target.value as SizePreset | "";
                if (value) onPreset(id, value);
              }}
              className="h-7 rounded-sm border border-control-border bg-bg px-1.5 text-xs text-text"
            >
              <option value="">Size preset</option>
              <option value="compact">Compact</option>
              <option value="standard">Standard</option>
              <option value="wide">Wide</option>
              <option value="full">Full</option>
            </select>
            <button
              type="button"
              aria-label={`Remove ${title}`}
              onClick={() => onRemoveDraft(id)}
              className="icon-btn inline-flex h-7 w-7 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-bad-ink"
            >
              <Trash size={14} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onHideNow(id)}
            aria-label={`Hide ${title}`}
            className="icon-btn ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
          >
            <EyeSlash size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      <div
        inert={editing}
        className={
          editing
            ? "pointer-events-none min-h-0 flex-1 select-none overflow-hidden opacity-75"
            : "flex min-h-0 flex-1 flex-col"
        }
      >
        <Body orgId={orgId} />
      </div>
    </section>
  );
}

function DashboardInner({ orgId, editing, onEditingChange, customizeButtonRef }: DashboardProps) {
  const { width, mounted, containerRef } = useContainerWidth({ measureBeforeMount: true });
  const saved = useDashboard((s) => s.saved);
  const currentBreakpoint: Breakpoint = breakpointForWidth(width || 1280);
  const activeBpRef = useRef<Breakpoint>(currentBreakpoint);
  activeBpRef.current = currentBreakpoint;

  const [draftSnapshot, setDraftSnapshot] = useState<DashboardSnapshot>(() =>
    copySnapshot(useDashboard.getState().saved),
  );
  const draftRef = useRef<DashboardSnapshot>(draftSnapshot);
  draftRef.current = draftSnapshot;

  const [undoStack, setUndoStack] = useState<DashboardSnapshot[]>([]);
  const [dirty, setDirty] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const gestureStartRef = useRef<DashboardSnapshot | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const addPopoverRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const { notify } = useUndoToast();

  const prevEditingRef = useRef(editing);
  useEffect(() => {
    if (editing && !prevEditingRef.current) {
      const fresh = copySnapshot(useDashboard.getState().saved);
      draftRef.current = fresh;
      setDraftSnapshot(fresh);
      setUndoStack([]);
      setDirty(false);
      setAddOpen(false);
    }
    if (!editing) {
      const latest = useDashboard.getState().saved;
      draftRef.current = latest;
      setDraftSnapshot(latest);
      setAddOpen(false);
    }
    prevEditingRef.current = editing;
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    draftRef.current = saved;
    setDraftSnapshot(saved);
    setDirty(false);
  }, [saved, editing]);

  useEffect(() => {
    if (!addOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setAddOpen(false);
        addButtonRef.current?.focus();
      }
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (addPopoverRef.current?.contains(target) || addButtonRef.current?.contains(target)) return;
      setAddOpen(false);
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [addOpen]);

  const activeSnapshot = editing ? draftSnapshot : saved;
  const activeItems = activeSnapshot.layouts[currentBreakpoint] ?? [];

  function commitDraft(next: DashboardSnapshot, previousForUndo?: DashboardSnapshot) {
    draftRef.current = next;
    if (previousForUndo) {
      setUndoStack((stack) => [...stack.slice(-49), previousForUndo]);
    }
    setDraftSnapshot(next);
    setDirty(!snapshotEquals(next, useDashboard.getState().saved));
  }

  function handleRglLayoutChange(_layout: Layout, allLayouts: ResponsiveLayouts) {
    if (!editing) return;
    const current = draftRef.current;
    const next = syncFromRglLayouts(allLayouts, current);
    if (next !== current) {
      draftRef.current = next;
      setDraftSnapshot(next);
    }
  }

  function handleGestureStart() {
    gestureStartRef.current = copySnapshot(draftRef.current);
  }

  function handleGestureStop(layout: Layout) {
    const start = gestureStartRef.current;
    gestureStartRef.current = null;
    const bp = activeBpRef.current;
    const merged = syncFromRglLayouts({ [bp]: layout }, draftRef.current);
    draftRef.current = merged;
    setDraftSnapshot(merged);
    if (start && !layoutsEqual(start.layouts, merged.layouts)) {
      setUndoStack((stack) => [...stack.slice(-49), start]);
    }
    setDirty(!snapshotEquals(merged, useDashboard.getState().saved));
  }

  function handleMove(key: WidgetKey, dx: number, dy: number) {
    const prev = draftRef.current;
    const next = moveWidget(prev, key, currentBreakpoint, dx, dy);
    if (next === prev || layoutsEqual(prev.layouts, next.layouts)) return;
    commitDraft(next, copySnapshot(prev));
    const moved = next.layouts[currentBreakpoint].find((it) => it.i === key);
    if (moved) {
      setAnnouncement(
        `Moved ${WIDGET_META[key].title} to column ${moved.x + 1}, row ${moved.y + 1}.`,
      );
    }
  }

  function handleResize(key: WidgetKey, dw: number, dh: number) {
    const prev = draftRef.current;
    const next = resizeWidget(prev, key, currentBreakpoint, dw, dh);
    const beforeItem = prev.layouts[currentBreakpoint].find((it) => it.i === key);
    const afterItem = next.layouts[currentBreakpoint].find((it) => it.i === key);
    if (next === prev || !itemChanged(beforeItem, afterItem)) return;
    commitDraft(next, copySnapshot(prev));
    if (afterItem) {
      setAnnouncement(
        `Resized ${WIDGET_META[key].title} to ${afterItem.w} by ${afterItem.h} grid units.`,
      );
    }
  }

  function handlePreset(key: WidgetKey, preset: SizePreset) {
    const prev = draftRef.current;
    const next = presetWidget(prev, key, currentBreakpoint, preset);
    const beforeItem = prev.layouts[currentBreakpoint].find((it) => it.i === key);
    const afterItem = next.layouts[currentBreakpoint].find((it) => it.i === key);
    if (next === prev || !itemChanged(beforeItem, afterItem)) return;
    commitDraft(next, copySnapshot(prev));
    if (afterItem) {
      setAnnouncement(
        `${WIDGET_META[key].title} set to ${preset} size (${afterItem.w} by ${afterItem.h}).`,
      );
    }
  }

  function handleRemoveDraft(key: WidgetKey) {
    const prev = draftRef.current;
    const next = removeWidgetFromSnapshot(prev, key);
    commitDraft(next, copySnapshot(prev));
    setAnnouncement(
      `Removed ${WIDGET_META[key].title} from the draft layout. Use Add widget to restore it, or Cancel to discard changes.`,
    );
    window.setTimeout(() => addButtonRef.current?.focus(), 0);
  }

  function handleUndo() {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    const restored = copySnapshot(last);
    setUndoStack((stack) => stack.slice(0, -1));
    draftRef.current = restored;
    setDraftSnapshot(restored);
    setDirty(!snapshotEquals(restored, useDashboard.getState().saved));
    setAnnouncement("Undid last layout change.");
  }

  function handleReset() {
    const prev = draftRef.current;
    const defaults = defaultSnapshot();
    commitDraft(defaults, copySnapshot(prev));
    setAnnouncement("Reset draft layout to the default dashboard. Save to apply it.");
  }

  function handleSave() {
    const next = useDashboard.getState().save({
      layouts: draftRef.current.layouts,
      hidden: draftRef.current.hidden,
    });
    draftRef.current = next;
    setDraftSnapshot(next);
    setUndoStack([]);
    setDirty(false);
    setAddOpen(false);
    onEditingChange(false);
    window.setTimeout(() => customizeButtonRef.current?.focus(), 0);
  }

  function handleCancel() {
    const latest = useDashboard.getState().saved;
    const fresh = copySnapshot(latest);
    draftRef.current = fresh;
    setDraftSnapshot(fresh);
    setUndoStack([]);
    setDirty(false);
    setAddOpen(false);
    onEditingChange(false);
    window.setTimeout(() => customizeButtonRef.current?.focus(), 0);
  }

  function handleHideNow(key: WidgetKey) {
    const title = WIDGET_META[key].title;
    const previous = useDashboard.getState().hideNow(key);
    notify(`Hid ${title} from your dashboard.`, () => {
      useDashboard.getState().restoreSaved(previous);
    });
  }

  function handleAddWidget(key: WidgetKey) {
    const prev = draftRef.current;
    if (!prev.hidden.includes(key)) return;
    const next = addWidgetToSnapshot(prev, key);
    commitDraft(next, copySnapshot(prev));
    setAnnouncement(`Added ${WIDGET_META[key].title} to the draft layout.`);
  }

  const dragConfig = useMemo(
    () => ({
      enabled: editing,
      handle: ".kairo-drag-handle",
      cancel: "button, a, input, select, textarea, [role='button'], .kairo-no-drag",
      threshold: 4,
      bounded: true,
      allowMobileScroll: true,
      enableUserSelectHack: false,
    }),
    [editing],
  );

  const resizeHandles: ResizeHandleAxis[] =
    currentBreakpoint === "lg" || currentBreakpoint === "md" ? WIDE_HANDLES : SMALL_HANDLES;

  const resizeConfig = useMemo(
    () => ({
      enabled: editing,
      handles: resizeHandles,
      enableUserSelectHack: false,
    }),
    [editing, resizeHandles],
  );

  const hiddenKeys = draftSnapshot.hidden.filter((key) => WIDGET_KEYS.includes(key));

  return (
    <div className="space-y-3">
      {editing && (
        <section
          aria-label="Dashboard customization"
          className="rounded-md border border-line bg-surface p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-sm font-medium text-text">Customizing layout</span>
                {dirty && (
                  <span className="text-xs font-medium text-warn-ink">Unsaved changes</span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-text2">
                Drag by the grip handle or use Move and Resize. Widget controls are paused while
                editing.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <button
                  ref={addButtonRef}
                  type="button"
                  aria-expanded={addOpen}
                  aria-controls={popoverId}
                  onClick={() => setAddOpen((open) => !open)}
                  className={buttonClass("secondary", "min-h-9 text-xs")}
                >
                  <Plus size={14} aria-hidden="true" />
                  Add widget
                </button>
                {addOpen && (
                  <div
                    ref={addPopoverRef}
                    id={popoverId}
                    role="dialog"
                    aria-label="Add widget to dashboard"
                    className="glass absolute left-0 top-full z-40 mt-2 w-72 max-w-[calc(100vw-32px)] rounded-md p-2"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 px-2 pt-1">
                      <span className="text-xs font-medium text-text">Hidden widgets</span>
                      <button
                        type="button"
                        onClick={() => {
                          setAddOpen(false);
                          addButtonRef.current?.focus();
                        }}
                        aria-label="Close add widget menu"
                        className="icon-btn inline-flex h-6 w-6 items-center justify-center rounded-sm text-text2 hover:text-text"
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                    {hiddenKeys.length === 0 ? (
                      <p className="px-2 py-2 text-xs text-text">
                        All 8 widgets are on your dashboard.
                      </p>
                    ) : (
                      <ul className="divide-y divide-line">
                        {hiddenKeys.map((key) => (
                          <li
                            key={key}
                            className="flex items-center justify-between gap-3 px-2 py-2"
                          >
                            <span className="min-w-0 break-words text-xs text-text">
                              {WIDGET_META[key].title}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleAddWidget(key)}
                              aria-label={`Add ${WIDGET_META[key].title}`}
                              className="min-h-8 shrink-0 rounded-sm border border-control-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface2"
                            >
                              Add
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                className={buttonClass("secondary", "min-h-9 text-xs")}
              >
                Undo
              </button>
              <button
                type="button"
                onClick={handleReset}
                aria-label="Reset to default layout"
                className={buttonClass("secondary", "min-h-9 text-xs")}
              >
                Reset
              </button>
              <button
                type="button"
                onClick={handleCancel}
                className={buttonClass("ghost", "min-h-9 text-xs")}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                className={buttonClass("primary", "min-h-9 text-xs")}
              >
                Save layout
              </button>
            </div>
          </div>
          <div aria-live="polite" className="sr-only">
            {dirty ? "Unsaved changes" : ""}
          </div>
        </section>
      )}

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      <div ref={containerRef} className="w-full min-w-0">
        {mounted && width > 0 ? (
          <div className="kairo-grid" data-editing={editing ? "true" : "false"}>
            <Responsive
              width={width}
              layouts={activeSnapshot.layouts as ResponsiveLayouts}
              breakpoints={GRID_BREAKPOINTS}
              cols={GRID_COLS}
              rowHeight={ROW_HEIGHT}
              margin={GRID_MARGIN_MAP}
              containerPadding={CONTAINER_PADDING}
              compactor={verticalCompactor}
              onLayoutChange={handleRglLayoutChange}
              onDragStart={handleGestureStart}
              onDragStop={handleGestureStop}
              onResizeStart={handleGestureStart}
              onResizeStop={handleGestureStop}
              dragConfig={dragConfig}
              resizeConfig={resizeConfig}
            >
              {activeItems.map((item) => (
                <div key={item.i} className="min-w-0">
                  <WidgetCard
                    id={item.i as WidgetKey}
                    orgId={orgId}
                    editing={editing}
                    item={item}
                    onMove={handleMove}
                    onResize={handleResize}
                    onPreset={handlePreset}
                    onRemoveDraft={handleRemoveDraft}
                    onHideNow={handleHideNow}
                  />
                </div>
              ))}
            </Responsive>
          </div>
        ) : (
          <div
            className="min-h-[240px] rounded-md border border-line bg-surface"
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}

export interface DashboardProps {
  orgId: string;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  customizeButtonRef: React.RefObject<HTMLButtonElement | null>;
}

export function Dashboard(props: DashboardProps) {
  return (
    <UndoToastProvider>
      <DashboardInner {...props} />
    </UndoToastProvider>
  );
}
