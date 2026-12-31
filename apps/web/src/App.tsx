import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import { api } from "./api/client";
import { DEMO_ORG_ID, DEMO_USER, shouldAutoEnterDemo } from "./api/demo";
import type { Organization } from "./api/types";
import { Shell } from "./components/Shell";
import { AgentDetailPage } from "./pages/AgentDetailPage";
import { AgentsPage } from "./pages/AgentsPage";
import { ExecutionDetailPage } from "./pages/ExecutionDetailPage";
import { ExecutionsPage } from "./pages/ExecutionsPage";
import { LoginPage } from "./pages/LoginPage";
import { NewTaskPage } from "./pages/NewTaskPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WorkersPage } from "./pages/WorkersPage";
import { useAuth } from "./store/auth";
import { useOrg } from "./store/org";

function LoadingScreen({ label }: { label: string }) {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-bg p-6 text-sm text-text2">
      <div
        role="status"
        className="flex items-center gap-3 rounded-md border border-line bg-surface px-4 py-3"
      >
        <span className="kairo-skeleton h-2 w-2" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </div>
  );
}

function RequireAuth() {
  const token = useAuth((s) => s.token);
  const setAuth = useAuth((s) => s.setAuth);
  const setOrg = useOrg((s) => s.setOrganizationId);
  const loc = useLocation();
  const autoDemo = !token && shouldAutoEnterDemo();

  useEffect(() => {
    if (autoDemo) {
      setAuth("demo-token", DEMO_USER);
      setOrg(DEMO_ORG_ID);
    }
  }, [autoDemo, setAuth, setOrg]);

  if (autoDemo) {
    return <LoadingScreen label="Opening the demo workspace…" />;
  }
  if (!token) {
    const from = `${loc.pathname}${loc.search}${loc.hash}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  return <Outlet />;
}

const EMPTY_ORGS: Organization[] = [];

function OrgGate() {
  const token = useAuth((s) => s.token);
  const storedOrgId = useOrg((s) => s.organizationId);
  const setOrg = useOrg((s) => s.setOrganizationId);
  const { orgId: urlOrgId } = useParams();
  const { data, isSuccess } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api<{ organizations: Organization[] }>("/v1/organizations", { token }),
    enabled: Boolean(token),
  });
  const orgs = data?.organizations ?? EMPTY_ORGS;
  const firstOrgId = orgs[0]?.id;

  useEffect(() => {
    if (!isSuccess || !firstOrgId) return;
    if (urlOrgId && orgs.some((o) => o.id === urlOrgId)) {
      if (storedOrgId !== urlOrgId) setOrg(urlOrgId);
      return;
    }
    if (!urlOrgId && (!storedOrgId || !orgs.some((o) => o.id === storedOrgId))) {
      setOrg(firstOrgId);
    }
  }, [firstOrgId, isSuccess, orgs, setOrg, storedOrgId, urlOrgId]);

  if (isSuccess && firstOrgId && urlOrgId && !orgs.some((o) => o.id === urlOrgId)) {
    return <Navigate to={`/orgs/${firstOrgId}/overview`} replace />;
  }

  return <Outlet />;
}

function OrgRedirect() {
  const token = useAuth((s) => s.token);
  const storedOrgId = useOrg((s) => s.organizationId);
  const { data, isPending } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api<{ organizations: Organization[] }>("/v1/organizations", { token }),
    enabled: Boolean(token),
  });
  const orgs = data?.organizations ?? [];
  const targetId = storedOrgId || orgs[0]?.id;

  if (targetId) return <Navigate to={`/orgs/${targetId}/overview`} replace />;
  if (isPending) return <LoadingScreen label="Loading your workspace…" />;
  return <Navigate to="/login" replace />;
}

function LegacyWorkspaceRedirect() {
  const { orgId = "" } = useParams();
  const location = useLocation();
  return <Navigate to={`/orgs/${orgId}/new${location.search}`} replace />;
}

function LegacyDraftsRedirect() {
  const { orgId = "" } = useParams();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set("tab", "drafts");
  return <Navigate to={`/orgs/${orgId}/new?${params.toString()}`} replace />;
}

function OrgIndexRedirect() {
  const { orgId = "" } = useParams();
  return <Navigate to={`/orgs/${orgId}/overview`} replace />;
}

function OrgLayout() {
  const { orgId = "" } = useParams();
  const setOrg = useOrg((s) => s.setOrganizationId);

  useEffect(() => {
    if (orgId) setOrg(orgId);
  }, [orgId, setOrg]);

  return (
    <Shell>
      <Outlet />
    </Shell>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<OrgGate />}>
          <Route path="/" element={<OrgRedirect />} />
          <Route path="/orgs/:orgId" element={<OrgLayout />}>
            <Route index element={<OrgIndexRedirect />} />
            <Route path="overview" element={<OverviewPage />} />
            <Route path="new" element={<NewTaskPage />} />
            <Route path="workspace" element={<LegacyWorkspaceRedirect />} />
            <Route path="drafts" element={<LegacyDraftsRedirect />} />
            <Route path="executions" element={<ExecutionsPage />} />
            <Route path="executions/:executionId" element={<ExecutionDetailPage />} />
            <Route path="agents" element={<AgentsPage />} />
            <Route path="agents/:agentId" element={<AgentDetailPage />} />
            <Route path="providers" element={<ProvidersPage />} />
            <Route path="workers" element={<WorkersPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<OrgIndexRedirect />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
