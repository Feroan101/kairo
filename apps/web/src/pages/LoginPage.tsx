import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Boxes, LockKeyhole, Sparkles } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { clearDemoSignedOut, DEMO_ORG_ID, DEMO_USER, isDemoMode } from "../api/demo";
import type { LoginResponse, Organization, User } from "../api/types";
import { Button, Field, Input, Panel } from "../components/ui";
import { useAuth } from "../store/auth";
import { useOrg } from "../store/org";

export function LoginPage() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [orgName, setOrgName] = useState("My Organization");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setAuth = useAuth((s) => s.setAuth);
  const setOrg = useOrg((s) => s.setOrganizationId);
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const target = (loc.state as { from?: string } | null)?.from ?? "/";

  function finish(token: string, user: User, organizationId?: string) {
    clearDemoSignedOut();
    setAuth(token, user);
    if (organizationId) setOrg(organizationId);
    void qc.invalidateQueries();
    nav(target, { replace: true });
  }

  function enterDemo() {
    finish("demo-token", DEMO_USER, DEMO_ORG_ID);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "register") {
        await api<User>("/v1/auth/register", {
          method: "POST",
          body: JSON.stringify({ email, password, displayName }),
        });
      }
      const login = await api<LoginResponse>("/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      let organizationId = isDemoMode() ? DEMO_ORG_ID : undefined;
      if (mode === "register" && !isDemoMode()) {
        const org = await api<Organization>("/v1/organizations", {
          method: "POST",
          token: login.token,
          body: JSON.stringify({ name: orgName || "My Organization" }),
        });
        organizationId = org.id;
      }
      finish(login.token, login.user, organizationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-screen bg-bg lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden flex-col justify-between overflow-hidden border-r border-line p-12 lg:flex">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_20%,rgba(125,211,167,0.14),transparent_35%),radial-gradient(circle_at_80%_70%,rgba(96,165,250,0.10),transparent_40%)]" />
        <div className="relative flex items-center gap-2 text-lg font-semibold">
          <Boxes size={20} className="text-accent" /> Kairo
        </div>
        <div className="relative max-w-xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-line bg-panel/60 px-3 py-1 text-xs text-muted">
            <Sparkles size={13} className="text-accent" /> Native agent execution
          </div>
          <h1 className="mt-6 text-5xl font-semibold leading-[1.05] tracking-tight">
            Describe the work. Let Kairo carry it out.
          </h1>
          <p className="mt-5 text-base leading-7 text-muted">
            One workspace to research, build, and verify autonomous work with real execution
            history.
          </p>
          <div className="mt-10 grid grid-cols-3 gap-4 text-sm">
            <div className="rounded-xl border border-line bg-panel/50 p-4">
              <div className="text-2xl font-semibold text-accent">01</div>
              <div className="mt-2 text-muted">Choose task</div>
            </div>
            <div className="rounded-xl border border-line bg-panel/50 p-4">
              <div className="text-2xl font-semibold text-accent">02</div>
              <div className="mt-2 text-muted">Review selection</div>
            </div>
            <div className="rounded-xl border border-line bg-panel/50 p-4">
              <div className="text-2xl font-semibold text-accent">03</div>
              <div className="mt-2 text-muted">Watch execution</div>
            </div>
          </div>
        </div>
        <div className="relative text-xs text-muted">Kairo · open source · self-hostable</div>
      </div>

      <div className="flex items-center justify-center p-6">
        <Panel className="w-full max-w-md space-y-6 p-7">
          <div className="lg:hidden flex items-center gap-2 text-lg font-semibold">
            <Boxes size={18} className="text-accent" /> Kairo
          </div>
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">
              {mode === "login" ? "Welcome back" : "Create your account"}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {isDemoMode()
                ? "Preview the full workspace instantly, or sign in with form data."
                : "Sign in to manage agents and executions."}
            </p>
          </div>

          {isDemoMode() && (
            <Button onClick={enterDemo} className="w-full">
              <span className="flex w-full items-center justify-center gap-2">
                <Sparkles size={15} /> Enter demo workspace <ArrowRight size={15} />
              </span>
            </Button>
          )}

          {isDemoMode() && (
            <div className="flex items-center gap-3 text-xs text-muted">
              <span className="h-px flex-1 bg-line" />
              or use credentials
              <span className="h-px flex-1 bg-line" />
            </div>
          )}

          <form className="space-y-4" onSubmit={submit}>
            {mode === "register" && (
              <Field label="Display name">
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                />
              </Field>
            )}
            <Field label="Email">
              <Input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </Field>
            <Field label="Password">
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={12}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
              />
            </Field>
            {mode === "register" && !isDemoMode() && (
              <Field label="Organization name">
                <Input value={orgName} onChange={(e) => setOrgName(e.target.value)} required />
              </Field>
            )}
            {error && (
              <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
                {error}
              </div>
            )}
            <Button type="submit" disabled={busy} className="w-full">
              <span className="flex w-full items-center justify-center gap-2">
                <LockKeyhole size={14} />{" "}
                {busy ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}
              </span>
            </Button>
          </form>
          <div className="text-center text-sm text-muted">
            {mode === "login" ? (
              <button
                type="button"
                className="underline decoration-line underline-offset-4 hover:text-text"
                onClick={() => setMode("register")}
              >
                Create an account
              </button>
            ) : (
              <button
                type="button"
                className="underline decoration-line underline-offset-4 hover:text-text"
                onClick={() => setMode("login")}
              >
                Use an existing account
              </button>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
