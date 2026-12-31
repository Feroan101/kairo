import { ArrowRight, LockKey } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { clearDemoSignedOut, DEMO_ORG_ID, DEMO_USER, isDemoMode } from "../api/demo";
import type { LoginResponse, Organization, User } from "../api/types";
import { BrandMark } from "../components/BrandMark";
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
  const from = (loc.state as { from?: string } | null)?.from;
  const target = from?.startsWith("/") && !from.startsWith("//") && from !== "/login" ? from : "/";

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
      setError(
        err instanceof Error
          ? err.message
          : "Could not sign in. Check your email and password, then try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-[100dvh] bg-bg lg:grid-cols-2">
      <div className="hidden flex-col justify-between border-r border-line bg-surface p-12 lg:flex">
        <div className="flex items-center gap-2.5 text-lg font-semibold text-text">
          <BrandMark size={28} /> Kairo
        </div>
        <div className="max-w-xl">
          <p className="text-xs font-medium text-text2">Native agent execution</p>
          <p className="mt-4 text-2xl font-semibold text-text">
            Describe the work. Check the route. Watch it run.
          </p>
          <p className="mt-4 text-base text-text2">
            Assign tasks to agents with the right model, tools, and worker, and keep a full record
            of every run.
          </p>
          <dl className="mt-10 grid grid-cols-3 gap-4 border-t border-line pt-6 text-sm">
            <div>
              <dt className="font-mono text-xs text-text2">01</dt>
              <dd className="mt-1 font-medium text-text">Write a task</dd>
            </div>
            <div>
              <dt className="font-mono text-xs text-text2">02</dt>
              <dd className="mt-1 font-medium text-text">Review routing</dd>
            </div>
            <div>
              <dt className="font-mono text-xs text-text2">03</dt>
              <dd className="mt-1 font-medium text-text">Inspect results</dd>
            </div>
          </dl>
        </div>
        <div className="text-xs text-text2">Kairo · open source · self-hostable</div>
      </div>

      <div className="flex items-center justify-center p-6">
        <Panel className="w-full max-w-md space-y-6 p-6 sm:p-8">
          <div className="flex items-center gap-2.5 text-base font-semibold text-text lg:hidden">
            <BrandMark size={26} /> Kairo
          </div>
          <div>
            <h1 className="text-xl font-semibold text-text">
              {mode === "login" ? "Sign in to Kairo" : "Create your Kairo account"}
            </h1>
            <p className="mt-1 text-sm text-text2">
              {isDemoMode()
                ? "Open the demo workspace instantly, or sign in with credentials."
                : "Use your work email and password to manage agents and tasks."}
            </p>
          </div>

          {isDemoMode() && (
            <>
              <Button onClick={enterDemo} className="w-full min-h-10">
                Enter demo workspace <ArrowRight size={16} aria-hidden="true" />
              </Button>
              <div className="flex items-center gap-3 text-xs text-text2">
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
                <span>or use credentials</span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
              </div>
            </>
          )}

          <form className="space-y-4" onSubmit={submit}>
            {mode === "register" && (
              <Field label="Display name">
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                  autoComplete="name"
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
              <div
                role="alert"
                className="rounded-sm border border-bad-border bg-bad-bg px-3 py-2 text-sm text-bad-ink"
              >
                {error}
              </div>
            )}
            <Button type="submit" disabled={busy} className="w-full min-h-10">
              <LockKey size={16} aria-hidden="true" />
              {busy ? "Signing in…" : mode === "login" ? "Sign in" : "Create account"}
            </Button>
          </form>

          <div className="text-center text-sm text-text2">
            {mode === "login" ? (
              <button
                type="button"
                className="min-h-9 underline decoration-line underline-offset-4 hover:text-text"
                onClick={() => {
                  setMode("register");
                  setError(null);
                }}
              >
                Create an account
              </button>
            ) : (
              <button
                type="button"
                className="min-h-9 underline decoration-line underline-offset-4 hover:text-text"
                onClick={() => {
                  setMode("login");
                  setError(null);
                }}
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
