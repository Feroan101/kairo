import { HttpError } from "../errors.ts";
import { PROVIDER_TYPE_LABELS, type ProviderType } from "./settings.ts";

export const PROVIDER_DEFAULTS: Record<
  ProviderType,
  { baseUrl: string | null; timeoutSeconds: number; discoverySupported: boolean }
> = {
  anthropic: {
    baseUrl: "https://api.anthropic.com/v1",
    timeoutSeconds: 30,
    discoverySupported: true,
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    timeoutSeconds: 30,
    discoverySupported: true,
  },
  ollama: {
    baseUrl: null,
    timeoutSeconds: 30,
    discoverySupported: true,
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    timeoutSeconds: 30,
    discoverySupported: true,
  },
};

function validationError(message: string): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message);
}

export function requiresCredential(provider: ProviderType): boolean {
  return provider !== "ollama";
}

export function supportsDiscovery(provider: ProviderType): boolean {
  return PROVIDER_DEFAULTS[provider].discoverySupported;
}

export function normalizeProviderBaseUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  if (typeof value !== "string") {
    throw validationError("baseUrl must be a string");
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw validationError("baseUrl must be a valid URL");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw validationError("baseUrl must use http or https");
  }
  if (url.username || url.password) {
    throw validationError("baseUrl must not contain credentials");
  }
  if (url.hash) {
    throw validationError("baseUrl must not contain a fragment");
  }
  if (url.search) {
    throw validationError("baseUrl must not contain a query string");
  }

  const normalized = url.toString();
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export function isTrustedProviderEndpoint(
  provider: ProviderType,
  baseUrl: string | null,
  trustedBaseUrls: ReadonlySet<string>,
): boolean {
  if (!baseUrl || baseUrl === PROVIDER_DEFAULTS[provider].baseUrl) {
    return true;
  }
  return trustedBaseUrls.has(baseUrl);
}

export function assertProviderBaseUrlAllowed(
  provider: ProviderType,
  baseUrl: string | null,
  trustedBaseUrls: ReadonlySet<string>,
): void {
  if (!isTrustedProviderEndpoint(provider, baseUrl, trustedBaseUrls)) {
    throw validationError(
      "Custom provider endpoints must be listed in PROVIDER_BASE_URL_ALLOWLIST",
    );
  }
}

export function resolveBaseUrl(provider: ProviderType, configuredBaseUrl: string | null): string {
  const baseUrl = configuredBaseUrl ?? PROVIDER_DEFAULTS[provider].baseUrl;
  if (!baseUrl) {
    throw validationError(`${PROVIDER_TYPE_LABELS[provider]} requires a base URL`);
  }
  return baseUrl;
}

export function validateCredentialForProvider(
  provider: ProviderType,
  credential: string | undefined,
  existingCredential?: string | null,
): string | undefined {
  if (!requiresCredential(provider)) {
    if (credential !== undefined) {
      throw validationError(`${PROVIDER_TYPE_LABELS[provider]} does not accept a credential`);
    }
    return undefined;
  }

  if (credential === undefined) {
    if (!existingCredential) {
      throw validationError(`${PROVIDER_TYPE_LABELS[provider]} requires a credential`);
    }
    return undefined;
  }

  const trimmed = credential.trim();
  if (!trimmed) {
    throw validationError("Credential must not be empty");
  }
  return trimmed;
}
