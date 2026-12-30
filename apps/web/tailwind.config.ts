import type { Config } from "tailwindcss";

function token(name: string) {
  return `rgb(var(${name}) / <alpha-value>)`;
}

export default {
  future: {
    hoverOnlyWhenSupported: true,
  },
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    fontFamily: {
      sans: ['"Geist Variable"', "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
      mono: ['"IBM Plex Mono"', "ui-monospace", "Menlo", "Consolas", "monospace"],
    },
    fontSize: {
      xs: ["0.75rem", { lineHeight: "1rem" }],
      sm: ["0.875rem", { lineHeight: "1.25rem" }],
      base: ["1rem", { lineHeight: "1.5rem" }],
      lg: ["1.125rem", { lineHeight: "1.625rem", letterSpacing: "-0.01em" }],
      xl: ["1.5rem", { lineHeight: "2rem", letterSpacing: "-0.015em" }],
      "2xl": ["1.75rem", { lineHeight: "2.125rem", letterSpacing: "-0.02em" }],
      "3xl": ["1.75rem", { lineHeight: "2.125rem", letterSpacing: "-0.02em" }],
      "4xl": ["1.75rem", { lineHeight: "2.125rem", letterSpacing: "-0.02em" }],
      "5xl": ["1.75rem", { lineHeight: "2.125rem", letterSpacing: "-0.02em" }],
    },
    borderRadius: {
      none: "0",
      sm: "2px",
      DEFAULT: "2px",
      md: "4px",
      lg: "4px",
      xl: "4px",
      "2xl": "4px",
      full: "4px",
    },
    extend: {
      colors: {
        bg: token("--c-bg"),
        panel: token("--c-surface"),
        panel2: token("--c-surface-2"),
        surface: token("--c-surface"),
        surface2: token("--c-surface-2"),
        elevated: token("--c-elevated"),
        line: token("--c-border"),
        "border-strong": token("--c-border-strong"),
        "control-border": token("--c-control-border"),
        text: token("--c-text"),
        text2: token("--c-text-2"),
        muted: token("--c-text-2"),
        accent: token("--c-accent-ink"),
        "accent-fill": token("--c-accent-fill"),
        "accent-hover": token("--c-accent-hover"),
        "accent-fg": token("--c-accent-fg"),
        "accent-ink": token("--c-accent-ink"),
        "accent-soft": token("--c-accent-soft"),
        "accent-soft-border": token("--c-accent-soft-border"),
        danger: token("--c-bad-ink"),
        warn: token("--c-warn-ink"),
        "good-ink": token("--c-good-ink"),
        "good-bg": token("--c-good-bg"),
        "good-border": token("--c-good-border"),
        "warn-ink": token("--c-warn-ink"),
        "warn-bg": token("--c-warn-bg"),
        "warn-border": token("--c-warn-border"),
        "bad-ink": token("--c-bad-ink"),
        "bad-bg": token("--c-bad-bg"),
        "bad-border": token("--c-bad-border"),
        "info-ink": token("--c-info-ink"),
        "info-bg": token("--c-info-bg"),
        "info-border": token("--c-info-border"),
      },
    },
  },
  plugins: [],
} satisfies Config;
