import type { Icon } from "@phosphor-icons/react";
import {
  BookmarkSimple,
  Compass,
  GearSix,
  HardDrives,
  ListBullets,
  MagnifyingGlass,
  Moon,
  PlugsConnected,
  Plus,
  Robot,
  SquaresFour,
  Sun,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAppearance } from "../store/appearance";

interface CommandItem {
  id: string;
  label: string;
  group: string;
  keywords: string;
  icon: Icon;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  onOpenGuide: () => void;
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

export function CommandPalette({ open, onOpenChange, orgId, onOpenGuide }: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const navigate = useNavigate();
  const theme = useAppearance((s) => s.theme);
  const toggleTheme = useAppearance((s) => s.toggleTheme);

  const closePalette = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    onOpenChange(false);
  };

  const commands = useMemo<CommandItem[]>(() => {
    const go = (path: string) => () => {
      navigate(path);
    };
    const base = `/orgs/${orgId}`;
    return [
      {
        id: "new-task",
        label: "New task",
        group: "Create",
        keywords: "create run start task composer prompt",
        icon: Plus,
        run: go(`${base}/new`),
      },
      {
        id: "drafts",
        label: "Open saved drafts",
        group: "Create",
        keywords: "draft saved tasks resume browser",
        icon: BookmarkSimple,
        run: go(`${base}/new?tab=drafts`),
      },
      {
        id: "overview",
        label: "Go to Overview",
        group: "Navigate",
        keywords: "home dashboard overview bench",
        icon: SquaresFour,
        run: go(`${base}/overview`),
      },
      {
        id: "activity",
        label: "Go to Activity",
        group: "Navigate",
        keywords: "executions runs history jobs execution",
        icon: ListBullets,
        run: go(`${base}/executions`),
      },
      {
        id: "agents",
        label: "Go to Agents",
        group: "Navigate",
        keywords: "agent bots workers agents create",
        icon: Robot,
        run: go(`${base}/agents`),
      },
      {
        id: "providers",
        label: "Go to Providers",
        group: "Infrastructure",
        keywords: "models api keys connections provider rotate",
        icon: PlugsConnected,
        run: go(`${base}/providers`),
      },
      {
        id: "workers",
        label: "Go to Workers",
        group: "Infrastructure",
        keywords: "compute runtime capacity machines worker connect",
        icon: HardDrives,
        run: go(`${base}/workers`),
      },
      {
        id: "settings",
        label: "Go to Settings",
        group: "Navigate",
        keywords: "preferences organization workspace settings",
        icon: GearSix,
        run: go(`${base}/settings`),
      },
      {
        id: "toggle-theme",
        label: theme === "obsidian" ? "Switch to Marble theme" : "Switch to Obsidian theme",
        group: "Appearance",
        keywords: "light dark theme color mode marble obsidian",
        icon: theme === "obsidian" ? Sun : Moon,
        run: () => toggleTheme(),
      },
      {
        id: "getting-started",
        label: "Open Getting started guide",
        group: "Help",
        keywords: "guide setup help onboarding steps tutorial",
        icon: Compass,
        run: () => onOpenGuide(),
      },
    ];
  }, [navigate, onOpenGuide, orgId, theme, toggleTheme]);

  const filtered = useMemo(() => {
    const words = normalizeSearch(query.trim()).split(/\s+/).filter(Boolean);
    if (words.length === 0) return commands;
    return commands.filter((item) => {
      const haystack = normalizeSearch(`${item.label} ${item.keywords} ${item.group}`);
      return words.every((word) => haystack.includes(word));
    });
  }, [commands, query]);

  const activeItem = filtered[activeIndex];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      restoreFocusRef.current = document.activeElement as HTMLElement | null;
      setQuery("");
      setActiveIndex(0);
      dialog.showModal();
      inputRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !activeItem) return;
    document.getElementById(`cmd-opt-${activeItem.id}`)?.scrollIntoView({ block: "nearest" });
  }, [activeItem, open]);

  function runItem(item: CommandItem | undefined) {
    if (!item) return;
    closePalette();
    item.run();
  }

  function handleDialogClose() {
    onOpenChange(false);
    const target = restoreFocusRef.current;
    if (target?.isConnected) target.focus();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="Jump to"
      className="kairo-palette"
      onClose={handleDialogClose}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          closePalette();
        }
      }}
      onClick={(event) => {
        if (event.target !== dialogRef.current) return;
        const rect = dialogRef.current.getBoundingClientRect();
        const inside =
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        if (!inside) closePalette();
      }}
    >
      <div className="flex items-center gap-3 border-b border-border-strong px-4 py-3">
        <MagnifyingGlass size={18} className="shrink-0 text-text2" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Jump to page or action"
          aria-expanded="true"
          aria-controls="command-listbox"
          aria-autocomplete="list"
          aria-activedescendant={activeItem ? `cmd-opt-${activeItem.id}` : undefined}
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder="Type a page, action, or setting…"
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIndex((i) =>
                filtered.length ? (i - 1 + filtered.length) % filtered.length : 0,
              );
            } else if (e.key === "Home" && query === "") {
              e.preventDefault();
              setActiveIndex(0);
            } else if (e.key === "End") {
              e.preventDefault();
              setActiveIndex(Math.max(0, filtered.length - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runItem(activeItem ?? filtered[0]);
            }
          }}
          className="min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1 text-base text-text placeholder:text-text2"
        />
        <kbd className="kbd-hint rounded-sm border border-border-strong px-1.5 py-0.5 font-mono text-xs text-text2">
          esc
        </kbd>
      </div>

      <p aria-live="polite" className="sr-only">
        {filtered.length} {filtered.length === 1 ? "command" : "commands"} available
      </p>

      {filtered.length > 0 ? (
        <div
          id="command-listbox"
          role="listbox"
          aria-label="Commands"
          className="max-h-[min(48dvh,360px)] overflow-y-auto overscroll-contain p-1.5"
        >
          {filtered.map((item, index) => {
            const ItemIcon = item.icon;
            const selected = index === activeIndex;
            return (
              <div
                key={item.id}
                id={`cmd-opt-${item.id}`}
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    runItem(item);
                  }
                }}
                onClick={() => runItem(item)}
                onMouseMove={() => {
                  if (activeIndex !== index) setActiveIndex(index);
                }}
                className={`flex min-h-10 cursor-pointer items-center justify-between gap-3 rounded-sm px-3 py-2 ${
                  selected ? "bg-accent-soft text-text" : "text-text"
                }`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <ItemIcon
                    size={16}
                    weight={selected ? "fill" : "regular"}
                    className={selected ? "shrink-0 text-accent-ink" : "shrink-0 text-text2"}
                    aria-hidden="true"
                  />
                  <span className="truncate text-sm font-medium">{item.label}</span>
                </span>
                <span className="shrink-0 text-xs text-text2">{item.group}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="px-4 py-10 text-center">
          <p className="text-sm font-medium text-text">No matching command</p>
          <p className="mt-1 text-xs text-text2">
            Try “task”, “providers”, “theme”, or “settings”.
          </p>
        </div>
      )}

      <div className="kbd-hint flex items-center gap-4 border-t border-border-strong px-4 py-2 text-xs text-text2">
        <span>↑↓ navigate</span>
        <span>↵ open</span>
        <span>esc close</span>
      </div>
    </dialog>
  );
}
