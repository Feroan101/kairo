import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  PropsWithChildren,
  ReactNode,
  TextareaHTMLAttributes,
} from "react";

export function Panel({ children, className = "" }: PropsWithChildren<{ className?: string }>) {
  return <div className={`rounded-lg border border-line bg-panel ${className}`}>{children}</div>;
}

export function Button(
  props: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "ghost" | "danger" },
) {
  const { tone = "primary", className = "", type = "button", ...rest } = props;
  const toneClass =
    tone === "primary"
      ? "bg-accent text-black hover:brightness-95"
      : tone === "danger"
        ? "bg-danger/15 text-danger border border-danger/40 hover:bg-danger/20"
        : "bg-transparent text-text border border-line hover:bg-panel2";
  return (
    <button
      {...rest}
      type={type}
      className={`rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50 ${toneClass} ${className}`}
    />
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent ${props.className ?? ""}`}
    />
  );
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent ${props.className ?? ""}`}
    />
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent ${props.className ?? ""}`}
    />
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="block space-y-1">
      <div className="text-xs text-muted">{label}</div>
      {children}
    </div>
  );
}

export function Badge({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "muted" | "good" | "warn" | "bad";
}) {
  const tones = {
    muted: "bg-panel2 text-muted",
    good: "bg-emerald-500/15 text-emerald-300",
    warn: "bg-amber-500/15 text-amber-300",
    bad: "bg-red-500/15 text-red-300",
  };
  return (
    <span className={`inline-flex rounded px-2 py-0.5 text-xs ${tones[tone]}`}>{children}</span>
  );
}

export function Empty({ children }: PropsWithChildren) {
  return (
    <div className="rounded-md border border-dashed border-line p-6 text-sm text-muted">
      {children}
    </div>
  );
}
