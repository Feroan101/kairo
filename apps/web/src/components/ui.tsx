import {
  type ButtonHTMLAttributes,
  cloneElement,
  type InputHTMLAttributes,
  isValidElement,
  type PropsWithChildren,
  type ReactNode,
  type TextareaHTMLAttributes,
  useId,
} from "react";

export function Panel({ children, className = "" }: PropsWithChildren<{ className?: string }>) {
  return <div className={`rounded-md border border-line bg-surface ${className}`}>{children}</div>;
}

export type ButtonTone = "primary" | "secondary" | "ghost" | "danger";

export function buttonClass(tone: ButtonTone = "secondary", className = ""): string {
  const toneClass =
    tone === "primary"
      ? "border-transparent bg-accent-fill text-accent-fg hover:bg-accent-hover"
      : tone === "danger"
        ? "border-bad-border bg-bad-bg text-bad-ink hover:border-bad-ink"
        : tone === "ghost"
          ? "border-transparent bg-transparent text-text hover:bg-surface2"
          : "border-control-border bg-surface text-text hover:bg-surface2";
  return `inline-flex min-h-9 items-center justify-center gap-2 rounded-sm border px-3 py-1.5 text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${toneClass} ${className}`;
}

export function Button(props: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: ButtonTone }) {
  const { tone = "primary", className = "", type = "button", ...rest } = props;
  return <button {...rest} type={type} className={buttonClass(tone, className)} />;
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-sm border border-control-border bg-bg px-3 py-2 text-sm text-text placeholder:text-muted focus:border-accent-ink ${props.className ?? ""}`}
    />
  );
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={`w-full rounded-sm border border-control-border bg-bg px-3 py-2 text-sm text-text placeholder:text-muted focus:border-accent-ink ${props.className ?? ""}`}
    />
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={`w-full rounded-sm border border-control-border bg-bg px-3 py-2 text-sm text-text focus:border-accent-ink ${props.className ?? ""}`}
    />
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  const generatedId = useId();
  const hasOwnId = isValidElement<{ id?: string }>(children) && Boolean(children.props.id);
  const controlId = hasOwnId ? children.props.id : generatedId;
  const control =
    isValidElement<{ id?: string; "aria-label"?: string }>(children) && !hasOwnId
      ? cloneElement(children, { id: controlId })
      : children;

  return (
    <div className="block space-y-1">
      <label htmlFor={controlId} className="block text-xs text-text2">
        {label}
      </label>
      {control}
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
    muted: "border-line bg-surface2 text-text2",
    good: "border-good-border bg-good-bg text-good-ink",
    warn: "border-warn-border bg-warn-bg text-warn-ink",
    bad: "border-bad-border bg-bad-bg text-bad-ink",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export function Empty({ children }: PropsWithChildren) {
  return (
    <div className="rounded-sm border border-dashed border-control-border bg-surface p-6 text-sm text-text2">
      {children}
    </div>
  );
}
