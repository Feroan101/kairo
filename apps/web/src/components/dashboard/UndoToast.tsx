import { X } from "@phosphor-icons/react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

interface ToastItem {
  id: number;
  message: string;
  onUndo?: () => void;
}

interface UndoToastContextValue {
  notify: (message: string, onUndo?: () => void) => void;
}

const UndoToastContext = createContext<UndoToastContextValue>({ notify: () => {} });

export function useUndoToast(): UndoToastContextValue {
  return useContext(UndoToastContext);
}

export function UndoToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const counterRef = useRef(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const dismiss = useCallback(() => {
    setToast(null);
    const box = boxRef.current;
    const previous = previousFocusRef.current;
    if (box && document.activeElement && box.contains(document.activeElement)) {
      if (previous?.isConnected) previous.focus();
      else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
    previousFocusRef.current = null;
  }, []);

  const notify = useCallback((message: string, onUndo?: () => void) => {
    counterRef.current += 1;
    const active = document.activeElement;
    previousFocusRef.current =
      active instanceof HTMLElement && !active.closest("[data-undo-toast]") ? active : null;
    setToast({ id: counterRef.current, message, onUndo });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => dismiss(), 7000);
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        dismiss();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [toast, dismiss]);

  return (
    <UndoToastContext.Provider value={{ notify }}>
      {children}
      {toast &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={boxRef}
            data-undo-toast=""
            role="status"
            className="glass fixed bottom-5 left-1/2 z-50 flex w-[calc(100vw-24px)] max-w-md -translate-x-1/2 flex-wrap items-center justify-between gap-3 rounded-md px-3 py-2 text-sm text-text"
          >
            <span dir="auto" className="min-w-0 flex-1 break-words text-text">
              {toast.message}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {toast.onUndo && (
                <button
                  type="button"
                  onClick={() => {
                    toast.onUndo?.();
                    dismiss();
                  }}
                  className="min-h-8 rounded-sm border border-control-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface2"
                >
                  Undo
                </button>
              )}
              <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss notification"
                className="icon-btn inline-flex h-8 w-8 items-center justify-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </UndoToastContext.Provider>
  );
}
