import type { Icon } from "@phosphor-icons/react";
import {
  CaretDoubleLeft,
  CaretDoubleRight,
  CaretRight,
  Compass,
  Flask,
  GearSix,
  HardDrives,
  List,
  ListBullets,
  MagnifyingGlass,
  Moon,
  Palette,
  PlugsConnected,
  PlusCircle,
  Robot,
  SignOut,
  SquaresFour,
  Sun,
  UserCircle,
  X,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type PropsWithChildren, useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import { isDemoMode, markDemoSignedOut } from "../api/demo";
import type { Execution, Organization, ProviderConnection } from "../api/types";
import { summarizeOnboarding } from "../lib/onboarding";
import { useAppearance } from "../store/appearance";
import { useAuth } from "../store/auth";
import { useOnboarding } from "../store/onboarding";
import { useOrg } from "../store/org";
import { usePreferences } from "../store/preferences";
import { AccentPickerPanel } from "./AccentControls";
import { BrandMark } from "./BrandMark";
import { CommandPalette } from "./CommandPalette";

interface NavItem {
  to: string;
  label: string;
  icon: Icon;
  cta?: boolean;
}

const topNav: NavItem[] = [
  { to: "overview", label: "Overview", icon: SquaresFour },
  { to: "new", label: "New task", icon: PlusCircle, cta: true },
  { to: "executions", label: "Activity", icon: ListBullets },
  { to: "agents", label: "Agents", icon: Robot },
];

const infraNav: NavItem[] = [
  { to: "providers", label: "Providers", icon: PlugsConnected },
  { to: "workers", label: "Workers", icon: HardDrives },
];

const sectionLabels: Record<string, string> = {
  overview: "Overview",
  new: "New task",
  executions: "Activity",
  agents: "Agents",
  providers: "Providers",
  workers: "Workers",
  settings: "Settings",
};

function formatRole(role?: string): string | null {
  if (!role) return null;
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function RailTooltip({ label }: { label: string }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none invisible absolute left-[calc(100%+10px)] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-sm border border-control-border bg-elevated px-2 py-1 text-xs font-medium text-text opacity-0 transition-opacity duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
    >
      {label}
    </span>
  );
}

function NavEntry({
  item,
  iconOnly,
  onNavigate,
}: {
  item: NavItem;
  iconOnly: boolean;
  onNavigate?: () => void;
}) {
  const { orgId = "" } = useParams();
  const ItemIcon = item.icon;
  const cta = Boolean(item.cta);

  return (
    <div className="relative group">
      <NavLink
        to={`/orgs/${orgId}/${item.to}`}
        aria-label={iconOnly ? item.label : undefined}
        onClick={onNavigate}
        className={({ isActive }) => {
          if (cta) {
            return `relative flex min-h-10 items-center gap-3 rounded-sm px-3 text-sm transition-colors duration-150 ${
              iconOnly ? "justify-center px-0" : ""
            } ${
              isActive
                ? "bg-accent-hover font-semibold text-accent-fg"
                : "bg-accent-fill font-medium text-accent-fg hover:bg-accent-hover"
            }`;
          }
          return `relative flex min-h-9 items-center gap-3 rounded-sm px-3 text-sm transition-colors duration-150 ${
            iconOnly ? "justify-center px-0" : ""
          } ${
            isActive
              ? "bg-accent-soft font-semibold text-text"
              : "font-medium text-text2 hover:bg-surface2 hover:text-text"
          }`;
        }}
      >
        {({ isActive }) => (
          <>
            {isActive && (
              <span
                aria-hidden="true"
                className={`absolute left-0 top-2 bottom-2 w-0.5 ${cta ? "bg-accent-fg" : "bg-accent-ink"}`}
              />
            )}
            <ItemIcon
              size={18}
              weight={isActive && !cta ? "fill" : "regular"}
              className={cta ? "shrink-0" : isActive ? "shrink-0 text-accent-ink" : "shrink-0"}
              aria-hidden="true"
            />
            {!iconOnly && (
              <>
                <span className="truncate">{item.label}</span>
                {cta && <kbd className="kbd-hint ml-auto font-mono text-xs text-accent-fg">N</kbd>}
              </>
            )}
          </>
        )}
      </NavLink>
      {iconOnly && <RailTooltip label={item.label} />}
    </div>
  );
}

function PrimaryNav({ iconOnly }: { iconOnly: boolean }) {
  return (
    <nav aria-label="Primary" data-tour="primary-nav" className="space-y-5">
      <div className="space-y-1">
        {topNav.map((item) => (
          <NavEntry key={item.to} item={item} iconOnly={iconOnly} />
        ))}
      </div>

      <div className="space-y-1">
        {iconOnly ? (
          <>
            <span className="sr-only">Infrastructure</span>
            <div aria-hidden="true" className="mx-2 mb-2 h-px bg-line" />
          </>
        ) : (
          <div className="px-3 pb-1 text-xs font-medium text-text2">Infrastructure</div>
        )}
        {infraNav.map((item) => (
          <NavEntry key={item.to} item={item} iconOnly={iconOnly} />
        ))}
      </div>
    </nav>
  );
}

interface OrgSelectProps {
  id: string;
  orgId: string;
  orgs: Organization[];
  currentRole?: string;
  iconOnly?: boolean;
  onChange: (nextOrgId: string) => void;
}

function OrgSelect({ id, orgId, orgs, currentRole, iconOnly, onChange }: OrgSelectProps) {
  const hasCurrent = orgs.some((org) => org.id === orgId);
  return (
    <div className={iconOnly ? "" : "px-1"}>
      <label
        htmlFor={id}
        className={iconOnly ? "sr-only" : "block px-2 pb-1 text-xs font-medium text-text2"}
      >
        Organization
      </label>
      <select
        id={id}
        aria-label={iconOnly ? "Organization" : undefined}
        value={orgId}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-9 w-full min-w-0 rounded-sm border border-control-border bg-bg px-2 text-xs text-text"
      >
        {!hasCurrent && orgId && <option value={orgId}>Current organization</option>}
        {orgs.map((org) => (
          <option key={org.id} value={org.id}>
            {org.name}
          </option>
        ))}
      </select>
      {!iconOnly && currentRole && (
        <p className="mt-1.5 px-2 text-xs text-text2">{formatRole(currentRole)}</p>
      )}
    </div>
  );
}

function SidebarFooter({
  iconOnly,
  orgId,
  orgs,
  currentRole,
  onOrgChange,
  onOpenGuide,
  doneCount,
  totalCount,
}: {
  iconOnly: boolean;
  orgId: string;
  orgs: Organization[];
  currentRole?: string;
  onOrgChange: (nextOrgId: string) => void;
  onOpenGuide: () => void;
  doneCount: number;
  totalCount: number;
}) {
  const orgSelectId = iconOnly ? "rail-org-select" : "sidebar-org-select";
  const settingsItem: NavItem = { to: "settings", label: "Settings", icon: GearSix };
  const guideBadge = `${doneCount}/${totalCount}`;

  return (
    <div className={`space-y-1 border-t border-line py-3 ${iconOnly ? "px-0" : "px-3"}`}>
      <NavEntry item={settingsItem} iconOnly={iconOnly} />
      <div className="relative group">
        <button
          type="button"
          onClick={onOpenGuide}
          aria-label={
            iconOnly ? `Getting started (${doneCount} of ${totalCount} steps done)` : undefined
          }
          className={`flex min-h-9 w-full items-center gap-3 rounded-sm px-3 text-sm font-medium text-text2 hover:bg-surface2 hover:text-text ${
            iconOnly ? "justify-center px-0" : ""
          }`}
        >
          <Compass size={18} aria-hidden="true" className="shrink-0" />
          {!iconOnly && (
            <>
              <span className="truncate">Getting started</span>
              <span className="sr-only">
                ({doneCount} of {totalCount} steps done)
              </span>
            </>
          )}
          {!iconOnly && guideBadge && (
            <span aria-hidden="true" className="ml-auto font-mono text-xs text-text2 tabular-nums">
              {guideBadge}
            </span>
          )}
        </button>
        {iconOnly && <RailTooltip label={`Getting started (${guideBadge})`} />}
      </div>
      <div className={iconOnly ? "pt-1" : "pt-2"}>
        <OrgSelect
          id={orgSelectId}
          orgId={orgId}
          orgs={orgs}
          currentRole={currentRole}
          iconOnly={iconOnly}
          onChange={onOrgChange}
        />
      </div>
    </div>
  );
}

export function Shell({ children }: PropsWithChildren) {
  const token = useAuth((s) => s.token);
  const user = useAuth((s) => s.user);
  const clear = useAuth((s) => s.clear);
  const { orgId = "" } = useParams();
  const setOrg = useOrg((s) => s.setOrganizationId);
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();

  const collapsed = usePreferences((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = usePreferences((s) => s.setSidebarCollapsed);
  const theme = useAppearance((s) => s.theme);
  const toggleTheme = useAppearance((s) => s.toggleTheme);
  const setTheme = useAppearance((s) => s.setTheme);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [accentOpen, setAccentOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const accentButtonRef = useRef<HTMLButtonElement>(null);
  const accentPopoverRef = useRef<HTMLDivElement>(null);
  const userButtonRef = useRef<HTMLButtonElement>(null);
  const userPopoverRef = useRef<HTMLDivElement>(null);
  const moreDialogRef = useRef<HTMLDialogElement>(null);

  const orgsQuery = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api<{ organizations: Organization[] }>("/v1/organizations", { token }),
    enabled: Boolean(token),
  });
  const orgs = orgsQuery.data?.organizations ?? [];
  const currentOrg = orgs.find((o) => o.id === orgId);

  const executionsQuery = useQuery({
    queryKey: ["executions", orgId],
    queryFn: () =>
      api<{ executions: Execution[] }>(`/v1/organizations/${orgId}/executions`, { token }),
    enabled: Boolean(orgId && token),
    staleTime: 15_000,
  });
  const providersQuery = useQuery({
    queryKey: ["providers", orgId],
    queryFn: () =>
      api<{ connections: ProviderConnection[] }>(`/v1/organizations/${orgId}/providers`, {
        token,
      }),
    enabled: Boolean(orgId && token),
    staleTime: 15_000,
  });

  const onboardingState = useOnboarding();
  const executions = executionsQuery.data?.executions ?? [];
  const connections = providersQuery.data?.connections ?? [];
  const onboardingSummary = summarizeOnboarding(onboardingState, {
    hasAnyExecution: executions.length > 0,
    hasCompletedExecution: executions.some((e) => e.status === "completed"),
    hasReadyProvider: connections.some(
      (c) => c.status === "active" && (c.hasCredential || c.type === "ollama"),
    ),
    isDemo: isDemoMode(),
  });

  const relPath = location.pathname.startsWith(`/orgs/${orgId}/`)
    ? location.pathname.slice(`/orgs/${orgId}/`.length)
    : location.pathname;
  const segments = relPath.split("/").filter(Boolean);
  const rootSegment = segments[0] || "overview";
  const isDetail = segments.length > 1;
  const tabParam = new URLSearchParams(location.search).get("tab");
  let sectionTitle = sectionLabels[rootSegment] ?? "Overview";
  if (rootSegment === "new" && tabParam === "drafts") sectionTitle = "Saved drafts";
  if (isDetail && rootSegment === "executions") sectionTitle = "Execution detail";
  if (isDetail && rootSegment === "agents") sectionTitle = "Agent detail";

  const safeRootSection = sectionLabels[rootSegment] ? rootSegment : "overview";
  const demo = isDemoMode();

  useEffect(() => {
    document.title = `${sectionTitle} · Kairo`;
  }, [sectionTitle]);

  useEffect(() => {
    const dialog = moreDialogRef.current;
    if (!dialog) return;
    if (moreOpen && !dialog.open) dialog.showModal();
    else if (!moreOpen && dialog.open) dialog.close();
  }, [moreOpen]);

  useEffect(() => {
    if (!moreOpen) useAppearance.getState().discardPreview();
  }, [moreOpen]);

  useEffect(() => {
    if (!accentOpen) useAppearance.getState().discardPreview();
  }, [accentOpen]);

  const lastLocationKeyRef = useRef(location.key);
  useEffect(() => {
    if (lastLocationKeyRef.current !== location.key) {
      lastLocationKeyRef.current = location.key;
      setAccentOpen(false);
      setUserOpen(false);
      setMoreOpen(false);
    }
  }, [location.key]);

  useEffect(() => {
    if (!accentOpen && !userOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        accentOpen &&
        !accentPopoverRef.current?.contains(target) &&
        !accentButtonRef.current?.contains(target)
      ) {
        setAccentOpen(false);
      }
      if (
        userOpen &&
        !userPopoverRef.current?.contains(target) &&
        !userButtonRef.current?.contains(target)
      ) {
        setUserOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (accentOpen) {
        setAccentOpen(false);
        accentButtonRef.current?.focus();
      }
      if (userOpen) {
        setUserOpen(false);
        userButtonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [accentOpen, userOpen]);

  const openGuide = useCallback(() => {
    useOnboarding.getState().reopen();
    setMoreOpen(false);
    setAccentOpen(false);
    setUserOpen(false);
    setPaletteOpen(false);
    navigate(`/orgs/${orgId}/overview?setup=1`);
  }, [navigate, orgId]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === "k") {
        event.preventDefault();
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
        setPaletteOpen(true);
        return;
      }
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat ||
        event.isComposing
      ) {
        return;
      }
      if (key !== "n") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      if (location.pathname !== `/orgs/${orgId}/new`) {
        navigate(`/orgs/${orgId}/new`);
        window.setTimeout(() => {
          document.querySelector<HTMLTextAreaElement>("[data-task-composer]")?.focus();
        }, 80);
      } else {
        document.querySelector<HTMLTextAreaElement>("[data-task-composer]")?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [location.pathname, navigate, orgId, paletteOpen]);

  async function signOut() {
    setUserOpen(false);
    setMoreOpen(false);
    try {
      await api("/v1/auth/logout", { method: "POST", token });
    } catch {
      // Clear local session even if the server logout endpoint is unreachable.
    }
    markDemoSignedOut();
    clear();
    setOrg(null);
    navigate("/login", { replace: true });
  }

  function handleOrgChange(nextOrgId: string) {
    if (!nextOrgId || nextOrgId === orgId) return;
    setOrg(nextOrgId);
    void qc.invalidateQueries();
    setMoreOpen(false);
    navigate(`/orgs/${nextOrgId}/${safeRootSection}`);
  }

  const mobileTabs: Array<{ to: string; label: string; icon: Icon }> = [
    { to: "overview", label: "Home", icon: SquaresFour },
    { to: "new", label: "New task", icon: PlusCircle },
    { to: "executions", label: "Activity", icon: ListBullets },
    { to: "agents", label: "Agents", icon: Robot },
  ];

  const moreActive =
    rootSegment === "providers" || rootSegment === "workers" || rootSegment === "settings";
  const guideBadge = `${onboardingSummary.doneCount}/${onboardingSummary.total}`;
  const email = user?.email ?? "Account";
  const moreLinks: NavItem[] = [
    { to: "providers", label: "Providers", icon: PlugsConnected },
    { to: "workers", label: "Workers", icon: HardDrives },
    { to: "settings", label: "Settings", icon: GearSix },
  ];

  return (
    <div className="min-h-[100dvh] bg-bg text-text">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <div className="flex min-h-[100dvh]">
        <aside
          aria-label="Sidebar"
          className={`sticky top-0 hidden h-[100dvh] shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-[180ms] motion-reduce:transition-none min-[1024px]:flex ${
            collapsed ? "w-16" : "w-[232px]"
          }`}
        >
          <div
            className={`flex items-center gap-2 pt-4 pb-3 ${
              collapsed ? "flex-col px-2" : "justify-between px-3"
            }`}
          >
            <Link
              to={`/orgs/${orgId}/overview`}
              aria-label={collapsed ? "Kairo — Overview" : undefined}
              className="flex items-center gap-2.5 rounded-sm"
            >
              <BrandMark size={28} />
              {!collapsed && (
                <span className="text-base font-semibold tracking-[-0.015em] text-text">Kairo</span>
              )}
            </Link>
            <button
              type="button"
              onClick={() => setSidebarCollapsed(!collapsed)}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              className="icon-btn grid h-8 w-8 place-items-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
            >
              {collapsed ? (
                <CaretDoubleRight size={16} aria-hidden="true" />
              ) : (
                <CaretDoubleLeft size={16} aria-hidden="true" />
              )}
            </button>
          </div>

          <div className={`flex-1 overflow-y-auto py-1 ${collapsed ? "px-2" : "px-3"}`}>
            <PrimaryNav iconOnly={collapsed} />
          </div>

          <SidebarFooter
            iconOnly={collapsed}
            orgId={orgId}
            orgs={orgs}
            currentRole={currentOrg?.role}
            onOrgChange={handleOrgChange}
            onOpenGuide={openGuide}
            doneCount={onboardingSummary.doneCount}
            totalCount={onboardingSummary.total}
          />
        </aside>

        <aside
          aria-label="Sidebar"
          className="sticky top-0 hidden h-[100dvh] w-16 shrink-0 flex-col border-r border-line bg-surface min-[700px]:flex min-[1024px]:hidden"
        >
          <div className="flex flex-col items-center px-2 pt-4 pb-3">
            <Link to={`/orgs/${orgId}/overview`} aria-label="Kairo — Overview">
              <BrandMark size={28} />
            </Link>
          </div>
          <div className="flex-1 overflow-y-auto px-2 py-1">
            <PrimaryNav iconOnly />
          </div>
          <div className="px-2">
            <SidebarFooter
              iconOnly
              orgId={orgId}
              orgs={orgs}
              onOrgChange={handleOrgChange}
              onOpenGuide={openGuide}
              doneCount={onboardingSummary.doneCount}
              totalCount={onboardingSummary.total}
            />
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-bg px-4 min-[1024px]:px-6">
            <div className="flex min-w-0 items-center gap-2">
              <Link
                to={`/orgs/${orgId}/overview`}
                className="flex items-center gap-2 rounded-sm min-[700px]:hidden"
                aria-label="Kairo — Overview"
              >
                <BrandMark size={26} />
                <span className="text-sm font-semibold text-text">Kairo</span>
              </Link>
              <div className="hidden min-w-0 items-center gap-2 min-[700px]:flex">
                <span className="max-w-[160px] truncate text-xs text-text2">
                  {currentOrg?.name ?? "Workspace"}
                </span>
                <CaretRight size={12} className="shrink-0 text-text2" aria-hidden="true" />
                <span className="truncate text-sm font-medium text-text">{sectionTitle}</span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={paletteOpen}
                aria-label="Jump to… (Command or Ctrl + K)"
                className="kairo-touch flex h-8 items-center gap-2 rounded-sm border border-control-border bg-surface px-2 text-xs text-text2 hover:bg-surface2 hover:text-text min-[1024px]:px-2.5"
              >
                <MagnifyingGlass size={16} aria-hidden="true" />
                <span className="hidden font-medium min-[1024px]:inline">Jump to…</span>
                <kbd className="kbd-hint hidden rounded-sm border border-line px-1 font-mono text-xs text-text2 min-[1280px]:inline">
                  ⌘K
                </kbd>
              </button>

              {demo && (
                <span
                  className="inline-flex items-center gap-1 rounded-sm border border-warn-border bg-warn-bg px-1.5 py-1 text-xs font-medium text-warn-ink"
                  title="Demo data: sample records run locally in this browser"
                >
                  <Flask size={14} aria-hidden="true" />
                  <span className="hidden min-[480px]:inline">Demo</span>
                  <span className="sr-only">Demo data</span>
                </span>
              )}

              <div className="relative">
                <button
                  ref={accentButtonRef}
                  type="button"
                  onClick={() => {
                    setUserOpen(false);
                    setAccentOpen((open) => !open);
                  }}
                  aria-label="Accent color"
                  aria-haspopup="dialog"
                  aria-expanded={accentOpen}
                  aria-controls="accent-popover"
                  className="icon-btn grid h-8 w-8 place-items-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
                >
                  <Palette size={18} aria-hidden="true" />
                </button>
                {accentOpen && (
                  <div
                    ref={accentPopoverRef}
                    id="accent-popover"
                    role="dialog"
                    aria-label="Accent color"
                    className="glass absolute right-0 top-[calc(100%+8px)] z-50 w-72 rounded-md p-3"
                  >
                    <AccentPickerPanel />
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "obsidian" ? "Switch to light theme" : "Switch to dark theme"}
                className="icon-btn grid h-8 w-8 place-items-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
              >
                {theme === "obsidian" ? (
                  <Moon size={18} aria-hidden="true" />
                ) : (
                  <Sun size={18} aria-hidden="true" />
                )}
              </button>

              <div className="relative">
                <button
                  ref={userButtonRef}
                  type="button"
                  onClick={() => {
                    setAccentOpen(false);
                    setUserOpen((open) => !open);
                  }}
                  aria-label="Account menu"
                  aria-haspopup="dialog"
                  aria-expanded={userOpen}
                  aria-controls="account-popover"
                  className="icon-btn grid h-8 w-8 place-items-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
                >
                  <UserCircle size={20} aria-hidden="true" />
                </button>
                {userOpen && (
                  <div
                    ref={userPopoverRef}
                    id="account-popover"
                    role="dialog"
                    aria-label="Account"
                    className="glass absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-md p-2"
                  >
                    <div className="px-2 pt-1 pb-2">
                      <p className="break-all text-sm font-medium text-text">{email}</p>
                      {currentOrg?.role && (
                        <p className="mt-0.5 text-xs text-text2">{formatRole(currentOrg.role)}</p>
                      )}
                    </div>
                    <Link
                      to={`/orgs/${orgId}/settings`}
                      onClick={() => setUserOpen(false)}
                      className="flex min-h-9 items-center gap-2 rounded-sm px-2 text-sm text-text hover:bg-accent-soft"
                    >
                      <GearSix size={16} aria-hidden="true" />
                      Workspace settings
                    </Link>
                    <button
                      type="button"
                      onClick={signOut}
                      className="mt-1 flex min-h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-sm font-medium text-text hover:bg-accent-soft"
                    >
                      <SignOut size={16} aria-hidden="true" />
                      Sign out
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>

          <main
            id="main-content"
            tabIndex={-1}
            className="min-w-0 flex-1 px-4 pt-5 pb-[calc(72px+env(safe-area-inset-bottom))] outline-none min-[700px]:px-6 min-[700px]:pb-8 min-[1024px]:px-8"
          >
            {children}
          </main>
        </div>
      </div>

      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface min-[700px]:hidden"
      >
        <div className="grid grid-cols-5" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
          {mobileTabs.map((item) => {
            const TabIcon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={`/orgs/${orgId}/${item.to}`}
                className={({ isActive }) =>
                  `flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-xs ${
                    isActive ? "font-semibold text-accent-ink" : "font-medium text-text2"
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <TabIcon size={20} weight={isActive ? "fill" : "regular"} aria-hidden="true" />
                    <span>{item.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-controls="mobile-more-sheet"
            className={`flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-xs ${
              moreOpen || moreActive ? "font-semibold text-accent-ink" : "font-medium text-text2"
            }`}
          >
            <List
              size={20}
              weight={moreOpen || moreActive ? "fill" : "regular"}
              aria-hidden="true"
            />
            <span>More</span>
          </button>
        </div>
      </nav>

      <dialog
        ref={moreDialogRef}
        id="mobile-more-sheet"
        aria-label="More navigation"
        className="kairo-sheet"
        onClose={() => setMoreOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setMoreOpen(false);
          }
        }}
        onClick={(event) => {
          if (event.target !== moreDialogRef.current || !moreDialogRef.current) return;
          const rect = moreDialogRef.current.getBoundingClientRect();
          const inside =
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom;
          if (!inside) setMoreOpen(false);
        }}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-base font-semibold text-text">More</h2>
          <button
            type="button"
            onClick={() => setMoreOpen(false)}
            aria-label="Close more menu"
            className="icon-btn grid h-10 w-10 place-items-center rounded-sm text-text2 hover:bg-surface2 hover:text-text"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="py-2">
          {moreLinks.map((item) => {
            const RowIcon = item.icon;
            return (
              <Link
                key={item.to}
                to={`/orgs/${orgId}/${item.to}`}
                onClick={() => setMoreOpen(false)}
                aria-current={rootSegment === item.to ? "page" : undefined}
                className={`flex min-h-12 items-center gap-3 px-4 text-sm font-medium ${
                  rootSegment === item.to
                    ? "bg-accent-soft text-accent-ink"
                    : "text-text hover:bg-surface2"
                }`}
              >
                <RowIcon size={18} aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={openGuide}
            className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm font-medium text-text hover:bg-surface2"
          >
            <Compass size={18} aria-hidden="true" />
            <span>Getting started</span>
            {!onboardingSummary.allResolved && (
              <span className="ml-auto font-mono text-xs text-text2 tabular-nums">
                {guideBadge}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              window.setTimeout(() => setPaletteOpen(true), 30);
            }}
            className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-sm font-medium text-text hover:bg-surface2"
          >
            <MagnifyingGlass size={18} aria-hidden="true" />
            <span>Jump to…</span>
          </button>
        </div>

        <div className="space-y-4 border-t border-line px-4 py-4">
          <fieldset className="m-0 flex items-center justify-between gap-3 border-0 p-0">
            <legend className="float-left text-xs font-medium text-text2">Theme</legend>
            <div className="flex gap-1">
              {(["obsidian", "marble"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={theme === option}
                  onClick={() => setTheme(option)}
                  className={`min-h-10 rounded-sm border px-3 text-xs font-medium ${
                    theme === option
                      ? "border-accent-ink bg-accent-soft text-accent-ink"
                      : "border-control-border bg-surface text-text"
                  }`}
                >
                  {option === "obsidian" ? "Obsidian" : "Marble"}
                </button>
              ))}
            </div>
          </fieldset>
          <AccentPickerPanel />
        </div>

        <div className="space-y-3 border-t border-line px-4 pt-4">
          <div>
            <label htmlFor="mobile-more-org" className="block pb-1 text-xs font-medium text-text2">
              Organization
            </label>
            <select
              id="mobile-more-org"
              value={orgId}
              onChange={(e) => handleOrgChange(e.target.value)}
              className="min-h-11 w-full rounded-sm border border-control-border bg-bg px-3 text-base text-text"
            >
              {!orgs.some((o) => o.id === orgId) && orgId && (
                <option value={orgId}>Current organization</option>
              )}
              {orgs.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 break-all text-xs text-text2">{email}</span>
            <button
              type="button"
              onClick={signOut}
              className="flex min-h-11 shrink-0 items-center gap-2 rounded-sm border border-control-border bg-surface px-3 text-xs font-medium text-text hover:bg-surface2"
            >
              <SignOut size={16} aria-hidden="true" />
              Sign out
            </button>
          </div>
        </div>
      </dialog>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        orgId={orgId}
        onOpenGuide={openGuide}
      />
    </div>
  );
}
