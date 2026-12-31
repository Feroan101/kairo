import { IconBase } from "@phosphor-icons/react";
import type { ComponentProps, ReactElement } from "react";

const glyph: ReactElement = (
  <path
    d="M74 48v160M182 48L104 128l78 80"
    fill="none"
    stroke="currentColor"
    strokeWidth="24"
    strokeLinecap="square"
    strokeLinejoin="miter"
  />
);

const weights: ComponentProps<typeof IconBase>["weights"] = new Map([
  ["thin", glyph],
  ["light", glyph],
  ["regular", glyph],
  ["bold", glyph],
  ["fill", glyph],
  ["duotone", glyph],
]);

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-grid shrink-0 place-items-center rounded-sm border border-accent-soft-border bg-accent-soft text-accent-ink"
      style={{ width: size, height: size }}
    >
      <IconBase size={Math.round(size * 0.64)} weights={weights} aria-hidden="true" />
    </span>
  );
}
