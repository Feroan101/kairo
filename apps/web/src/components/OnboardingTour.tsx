import { CaretLeft, CaretRight, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import {
  computeTourPopoverPosition,
  getTourStepMeta,
  nextTourStep,
  previousTourStep,
  TOUR_STEPS,
  type TourTargetRect,
} from "../lib/onboarding";
import { useOnboarding } from "../store/onboarding";
import { buttonClass } from "./ui";

function findVisibleTourTarget(target: string): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`);
  for (const el of Array.from(candidates)) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return el;
  }
  return null;
}

interface TourLayout {
  rect: TourTargetRect | null;
  top: number;
  left: number;
}

function layoutsEqual(a: TourLayout | null, b: TourLayout): boolean {
  if (!a) return false;
  if (a.top !== b.top || a.left !== b.left) return false;
  if (!a.rect || !b.rect) return a.rect === b.rect;
  return (
    a.rect.top === b.rect.top &&
    a.rect.left === b.rect.left &&
    a.rect.right === b.rect.right &&
    a.rect.bottom === b.rect.bottom &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height
  );
}

export function OnboardingTour() {
  const tourStep = useOnboarding((s) => s.tourStep);
  const setTourStep = useOnboarding((s) => s.setTourStep);
  const skipStep = useOnboarding((s) => s.skipStep);
  const finishTour = useOnboarding((s) => s.finishTour);

  const meta = getTourStepMeta(tourStep);
  const target = meta?.target ?? null;
  const popoverRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<TourLayout | null>(null);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;
    let scrolled = false;

    const measure = () => {
      if (cancelled) return;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const el = findVisibleTourTarget(target);
      let rect: TourTargetRect | null = null;
      if (el) {
        let bounds = el.getBoundingClientRect();
        if (!scrolled && (bounds.top < 0 || bounds.bottom > viewport.height)) {
          scrolled = true;
          el.scrollIntoView({ block: "nearest" });
          bounds = el.getBoundingClientRect();
        }
        rect = {
          top: bounds.top,
          left: bounds.left,
          right: bounds.right,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height,
        };
      } else {
        attempts += 1;
        if (attempts < 12) {
          timer = window.setTimeout(measure, 120);
        }
      }
      const popoverSize = {
        width: popoverRef.current?.offsetWidth ?? Math.min(320, viewport.width - 24),
        height: popoverRef.current?.offsetHeight ?? 200,
      };
      const position = computeTourPopoverPosition(rect, viewport, popoverSize);
      const next: TourLayout = { rect, ...position };
      setLayout((prev) => (layoutsEqual(prev, next) ? prev : next));
    };

    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [target]);

  useEffect(() => {
    if (!meta) return;
    popoverRef.current?.focus({ preventScroll: true });
  }, [meta]);

  useEffect(() => {
    if (!meta) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setTourStep(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [meta, setTourStep]);

  if (!meta || tourStep === null) return null;

  const isLast = nextTourStep(tourStep) === null;
  const highlight =
    layout?.rect && typeof window !== "undefined"
      ? (() => {
          const top = Math.max(4, layout.rect.top - 4);
          const bottom = Math.min(window.innerHeight - 4, layout.rect.bottom + 4);
          return {
            top,
            left: layout.rect.left - 4,
            width: layout.rect.width + 8,
            height: Math.max(8, bottom - top),
          };
        })()
      : null;

  function handleNext() {
    if (tourStep === null) return;
    const next = nextTourStep(tourStep);
    if (next === null) finishTour();
    else setTourStep(next);
  }

  return (
    <>
      {highlight && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-40 rounded-md border-2 border-accent-ink transition-[top,left,width,height] duration-150 motion-reduce:transition-none"
          style={highlight}
        />
      )}
      <div
        ref={popoverRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby="onboarding-tour-title"
        aria-describedby="onboarding-tour-body"
        tabIndex={-1}
        className="glass fixed z-50 w-[min(320px,calc(100vw-24px))] rounded-md p-4 outline-none"
        style={{
          top: layout?.top ?? 24,
          left: layout?.left ?? 12,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-text2">
            Workspace tour{" "}
            <span className="font-mono tabular-nums text-text">
              {meta.step + 1}/{TOUR_STEPS.length}
            </span>
          </p>
          <button
            type="button"
            onClick={() => setTourStep(null)}
            aria-label="Close tour"
            className="grid h-7 w-7 place-items-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <h2 id="onboarding-tour-title" className="mt-2 text-base font-semibold text-text">
          {meta.title}
        </h2>
        <p id="onboarding-tour-body" className="mt-1 text-sm text-text2">
          {meta.body}
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <button
            type="button"
            onClick={() => {
              skipStep("explore");
              setTourStep(null);
            }}
            className="min-h-8 rounded-sm px-2 text-xs font-medium text-text2 hover:bg-surface2 hover:text-text"
          >
            Skip tour
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={tourStep === 0}
              onClick={() => setTourStep(previousTourStep(tourStep))}
              className={buttonClass("secondary", "min-h-8 px-2.5 py-1 text-xs")}
            >
              <CaretLeft size={14} aria-hidden="true" />
              Back
            </button>
            <button
              type="button"
              onClick={handleNext}
              className={buttonClass("primary", "min-h-8 px-2.5 py-1 text-xs")}
            >
              {isLast ? "Finish tour" : "Next"}
              {!isLast && <CaretRight size={14} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
