import { useState } from "react";
import { ACCENT_SWATCH_HEX, ACCENTS, useAppearance } from "../store/appearance";

export function AccentPickerPanel({ showHeading = false }: { showHeading?: boolean }) {
  const theme = useAppearance((s) => s.theme);
  const previewTheme = useAppearance((s) => s.previewTheme);
  const accent = useAppearance((s) => s.accent);
  const previewAccent = useAppearance((s) => s.previewAccent);
  const preview = useAppearance((s) => s.preview);
  const applyPreview = useAppearance((s) => s.applyPreview);
  const discardPreview = useAppearance((s) => s.discardPreview);
  const resetAccent = useAppearance((s) => s.resetAccent);

  const [announcement, setAnnouncement] = useState("");

  const effectiveTheme = previewTheme ?? theme;
  const selectedAccent = previewAccent ?? accent;
  const hasPreview = previewAccent !== null || previewTheme !== null;
  const previewAccentLabel =
    ACCENTS.find((item) => item.key === selectedAccent)?.label ?? selectedAccent;
  const committedAccentLabel = ACCENTS.find((item) => item.key === accent)?.label ?? accent;
  const previewThemeLabel = (previewTheme ?? theme) === "marble" ? "Marble" : "Obsidian";

  const previewDescription = previewTheme
    ? `${previewThemeLabel} theme with ${previewAccentLabel} accent`
    : `${previewAccentLabel} accent`;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        {showHeading ? (
          <h3 className="text-sm font-semibold text-text">Accent color</h3>
        ) : (
          <span className="text-xs font-medium text-text2">Accent color</span>
        )}
        {accent !== "teal" && !hasPreview && (
          <button
            type="button"
            className="min-h-6 text-xs text-accent-ink underline-offset-2 hover:underline"
            onClick={() => {
              resetAccent();
              setAnnouncement("Accent reset to Teal");
            }}
          >
            Reset accent to Teal
          </button>
        )}
      </div>

      <fieldset aria-label="Preview an accent color" className="m-0 border-0 p-0">
        <div className="grid grid-cols-5 gap-2">
          {ACCENTS.map((item) => {
            const isSelected = selectedAccent === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-label={`Preview ${item.label} accent`}
                aria-pressed={isSelected}
                onClick={() => preview({ accent: item.key })}
                className={`h-8 w-full rounded-sm border p-1 transition-colors duration-150 ${
                  isSelected
                    ? "border-accent-ink bg-accent-soft"
                    : "border-control-border bg-surface hover:bg-surface2"
                }`}
              >
                <span
                  className="block h-full w-full rounded-[1px]"
                  style={{ backgroundColor: ACCENT_SWATCH_HEX[item.key][effectiveTheme] }}
                />
              </button>
            );
          })}
        </div>
      </fieldset>

      <p className="text-xs text-text2" aria-live="polite">
        {hasPreview ? `Previewing ${previewDescription}` : `Saved accent: ${committedAccentLabel}`}
      </p>

      {hasPreview && (
        <div className="space-y-2 rounded-sm border border-accent-soft-border bg-accent-soft p-2.5">
          <p className="text-xs font-medium text-text">
            Previewing {previewDescription} — not saved yet
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                applyPreview();
                setAnnouncement(`Saved ${previewDescription}`);
              }}
              className="min-h-8 rounded-sm border border-transparent bg-accent-fill px-2.5 py-1 text-xs font-medium text-accent-fg hover:bg-accent-hover"
            >
              Apply accent
            </button>
            <button
              type="button"
              onClick={() => {
                discardPreview();
                setAnnouncement("Discarded accent preview");
              }}
              className="min-h-8 rounded-sm border border-control-border bg-surface px-2.5 py-1 text-xs font-medium text-text hover:bg-surface2"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
