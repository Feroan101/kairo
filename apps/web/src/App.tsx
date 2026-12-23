import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";
import { api } from "./api/client";
import { DEMO_ORG_ID, DEMO_USER, shouldAutoEnterDemo } from "./api/demo";
import type { Organization } from "./api/types";
import { Shell } from "./components/Shell";
import { AgentDetailPage } from "./pages/AgentDetailPage";
import { AgentsPage } from "./pages/AgentsPage";
import { DraftsPage } from "./pages/DraftsPage";
import { ExecutionDetailPage } from "./pages/ExecutionDetailPage";
import { ExecutionsPage } from "./pages/ExecutionsPage";
import { LoginPage } from "./pages/LoginPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WorkersPage } from "./pages/WorkersPage";
import { WorkspacePage } from "./pages/WorkspacePage";
import { useAuth } from "./store/auth";
import { useOrg } from "./store/org";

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
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-sm text-muted">
        <div className="flex items-center gap-3 rounded-lg border border-line bg-panel px-5 py-4">
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
          Opening the demo workspace...
        </div>
      </div>
    );
  }
  if (!token) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return <Outlet />;
}

function OrgGate() {
  const token = useAuth((s) => s.token);
  const orgId = useOrg((s) => s.organizationId);
  const setOrg = useOrg((s) => s.setOrganizationId);
  const { data } = useQuery({
    queryKey: ["orgs"],
    queryFn: () => api<{ organizations: Organization[] }>("/v1/organizations", { token }),
    enabled: !!token,
  });
  const orgs = data?.organizations ?? [];
  const firstOrg = orgs[0];
  if (firstOrg && (!orgId || !orgs.some((o) => o.id === orgId))) {
    setOrg(firstOrg.id);
  }
  return <Outlet />;
}

function OrgRedirect() {
  const orgId = useOrg((s) => s.organizationId);
  if (orgId) return <Navigate to={`/orgs/${orgId}/workspace`} replace />;
  return <Navigate to="/login" replace />;
}

function OrgLayout() {
  const { orgId = "" } = useParams();
  const setOrg = useOrg((s) => s.setOrganizationId);
  if (orgId) setOrg(orgId);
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
            <Route index element={<Navigate to="workspace" replace />} />
            <Route path="workspace" element={<WorkspacePage />} />
            <Route path="drafts" element={<DraftsPage />} />
            <Route path="executions" element={<ExecutionsPage />} />
            <Route path="executions/:executionId" element={<ExecutionDetailPage />} />
            <Route path="agents" element={<AgentsPage />} />
            <Route path="agents/:agentId" element={<AgentDetailPage />} />
            <Route path="providers" element={<ProvidersPage />} />
            <Route path="workers" element={<WorkersPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
