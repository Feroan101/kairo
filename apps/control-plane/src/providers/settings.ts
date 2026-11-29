import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { HttpError } from "../errors.ts";

export const PROVIDER_TYPES = ["anthropic", "gemini", "ollama", "openai"] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  anthropic: "Claude (Anthropic)",
  gemini: "Gemini",
  ollama: "Ollama",
  openai: "OpenAI",
};

export const ModelCapabilitiesSchema = Type.Object(
  {
    streaming: Type.Boolean(),
    toolCalls: Type.Boolean(),
    structuredOutput: Type.Boolean(),
  },
  { additionalProperties: false },
);

export type ModelCapabilities = Static<typeof ModelCapabilitiesSchema>;

export const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  streaming: true,
  toolCalls: true,
  structuredOutput: false,
};

export const ProviderConnectionSettingsSchema = Type.Object(
  {
    organization: Type.Optional(
      Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" }),
    ),
    timeoutSeconds: Type.Optional(Type.Number({ minimum: 1, maximum: 300 })),
  },
  { additionalProperties: false },
);

export type ProviderConnectionSettings = Static<typeof ProviderConnectionSettingsSchema>;

const ALLOWED_SETTINGS_KEYS: Record<ProviderType, readonly (keyof ProviderConnectionSettings)[]> = {
  anthropic: ["timeoutSeconds"],
  gemini: ["timeoutSeconds"],
  ollama: ["timeoutSeconds"],
  openai: ["organization", "timeoutSeconds"],
};

function validationError(message: string): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message);
}

export function normalizeProviderSettings(
  type: ProviderType,
  value: unknown,
): ProviderConnectionSettings {
  const settings = value ?? {};
  if (!Value.Check(ProviderConnectionSettingsSchema, settings)) {
    throw validationError("Invalid provider settings");
  }

  const allowed = new Set<string>(ALLOWED_SETTINGS_KEYS[type]);
  for (const key of Object.keys(settings as ProviderConnectionSettings)) {
    if (!allowed.has(key)) {
      throw validationError(`${key} is not supported for ${PROVIDER_TYPE_LABELS[type]}`);
    }
  }

  return Value.Clone(settings) as ProviderConnectionSettings;
}
