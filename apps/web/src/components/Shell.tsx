import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  Bot,
  Boxes,
  Cpu,
  History,
  LogOut,
  Plug,
  Settings,
  ShieldCheck,
  SquarePen,
} from "lucide-react";
import type { PropsWithChildren } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { api } from "../api/client";
import { isDemoMode, markDemoSignedOut } from "../api/demo";
import type { Organization } from "../api/types";
import { useAuth } from "../store/auth";
import { useOrg } from "../store/org";
import { Button, Select } from "./ui";

const primaryNav = [
  { to: "workspace", label: "New task", icon: SquarePen },
  { to: "drafts", label: "Saved tasks", icon: Bookmark },
  { to: "executions", label: "History", icon: History },
];

const manageNav = [
  { to: "agents", label: "Agents", icon: Bot },
  { to: "providers", label: "Providers", icon: Plug },
  { to: "workers", label: "Workers", icon: Cpu },
];

const systemNav = [{ to: "settings", label: "Settings", icon: Settings }];

function NavGroup({
  title,
  items,
  orgId,
}: {
  title: string;
  items: typeof primaryNav;
  orgId: string;
}) {
  return (
    <div className="space-y-1">
      <div className="px-3 text-[10px] font-medium uppercase tracking-[0.14em] text-muted/70">
        {title}
      </div>
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={`/orgs/${orgId}/${item.to}`}
            className={({ isActive }) => {
              const linkClass = isActive
                ? "bg-panel2 text-text shadow-[inset_0_0_0_1px_rgba(125,211,167,0.08)]"
                : "text-muted hover:bg-panel2/60 hover:text-text";
              return `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${linkClass}`;
            }}
          >
            {({ isActive }) => (
              <>
                <Icon size={16} className={isActive ? "text-accent" : undefined} />
                {item.label}
              </>
            )}
          </NavLink>
        );
      })}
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
  const qc = useQueryClient();
  const orgs = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api<{ organizations: Organization[] }>("/v1/organizations", { token }),
  });
  const current = orgs.data?.organizations.find((o) => o.id === orgId);

  async function signOut() {
    try {
      await api("/v1/auth/logout", { method: "POST", token });
    } catch {}
    markDemoSignedOut();
    clear();
    setOrg(null);
    navigate("/login", { replace: true });
  }

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_85%_-10%,rgba(125,211,167,0.08),transparent_35%)] text-text">
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-line bg-panel/40 p-4 backdrop-blur md:flex">
          <Link
            to="/"
            className="mb-8 flex items-center gap-2 px-2 text-lg font-semibold tracking-tight"
          >
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent/10 text-accent">
              <Boxes size={18} />
            </span>{" "}
            Kairo
          </Link>
          <div className="space-y-7">
            <NavGroup title="Workspace" items={primaryNav} orgId={orgId} />
            <NavGroup title="Manage" items={manageNav} orgId={orgId} />
            <NavGroup title="System" items={systemNav} orgId={orgId} />
          </div>
          <div className="mt-auto space-y-3">
            <div className="rounded-lg border border-line bg-bg/40 p-3">
              <div className="text-[10px] uppercase tracking-[0.14em] text-muted/70">
                Organization
              </div>
              <Select
                className="mt-2"
                value={orgId}
                onChange={(e) => {
                  setOrg(e.target.value);
                  navigate(`/orgs/${e.target.value}/workspace`);
                  void qc.invalidateQueries();
                }}
              >
                {(orgs.data?.organizations ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
              {current?.role && <div className="mt-2 text-xs text-muted">{current.role}</div>}
            </div>
            {isDemoMode() && (
              <div className="flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
                <ShieldCheck size={14} /> Demo mode
              </div>
            )}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-line bg-bg/80 px-4 py-3 backdrop-blur sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <Link to="/" className="flex items-center gap-2 md:hidden">
                <Boxes size={18} className="text-accent" />
                <span className="font-semibold">Kairo</span>
              </Link>
              <div className="hidden text-sm text-muted sm:block">
                {current?.name ?? "Workspace"}
              </div>
              <div className="hidden h-4 w-px bg-line sm:block" />
              <div className="hidden text-xs text-muted sm:block">Native agent harness</div>
            </div>
            <div className="flex items-center gap-3">
              {isDemoMode() && (
                <span className="rounded-full border border-amber-500/20 bg-amber-500/5 px-2 py-1 text-[11px] text-amber-200 md:hidden">
                  Demo
                </span>
              )}
              <span className="hidden text-sm text-muted sm:block">{user?.email}</span>
              <Button tone="ghost" onClick={signOut} aria-label="Sign out">
                <LogOut size={14} />
                <span className="hidden sm:inline">Sign out</span>
              </Button>
            </div>
          </header>
          <nav className="flex gap-1 overflow-x-auto border-b border-line bg-panel/30 px-4 py-2 md:hidden">
            {[...primaryNav, ...manageNav, ...systemNav].map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={`/orgs/${orgId}/${item.to}`}
                  className={({ isActive }) =>
                    `flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 text-xs ${isActive ? "bg-panel2 text-text" : "text-muted"}`
                  }
                >
                  <Icon size={14} /> {item.label}
                </NavLink>
              );
            })}
          </nav>
          <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">{children}</main>
        </div>
      </div>
    </div>
  );
}
