import { PROVIDER_DEFAULTS, resolveBaseUrl } from "./catalog.ts";
import {
  DEFAULT_MODEL_CAPABILITIES,
  type ModelCapabilities,
  type ProviderConnectionSettings,
  type ProviderType,
} from "./settings.ts";

export type ProviderFetch = typeof fetch;

export const PROVIDER_RESULT_CODES = [
  "VALID",
  "DISCOVERY_UNSUPPORTED",
  "PROVIDER_UNAUTHORIZED",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_TIMEOUT",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_INVALID_RESPONSE",
  "PROVIDER_REQUEST_FAILED",
] as const;

export type ProviderResultCode = (typeof PROVIDER_RESULT_CODES)[number];

const RESULT_MESSAGES: Record<ProviderResultCode, string> = {
  VALID: "Provider connection is reachable.",
  DISCOVERY_UNSUPPORTED: "This provider does not expose model discovery.",
  PROVIDER_UNAUTHORIZED: "Provider rejected the configured credentials.",
  PROVIDER_RATE_LIMITED: "Provider rate limit was reached; try again later.",
  PROVIDER_TIMEOUT: "Provider did not respond before the timeout.",
  PROVIDER_UNAVAILABLE: "Provider is temporarily unavailable.",
  PROVIDER_INVALID_RESPONSE: "Provider returned an unexpected response.",
  PROVIDER_REQUEST_FAILED: "Provider request failed.",
};

export interface ProviderValidationResult {
  ok: boolean;
  code: ProviderResultCode;
  message: string;
}

export interface DiscoveredModel {
  modelId: string;
  displayName: string;
  capabilities: ModelCapabilities;
}

export interface ProviderDiscoveryResult extends ProviderValidationResult {
  models: DiscoveredModel[];
}

export interface ProviderRequest {
  provider: ProviderType;
  configuredBaseUrl: string | null;
  credential?: string;
  settings: ProviderConnectionSettings;
}

function result(code: ProviderResultCode): ProviderValidationResult {
  return { ok: code === "VALID", code, message: RESULT_MESSAGES[code] };
}

function discoveryFailure(code: ProviderResultCode): ProviderDiscoveryResult {
  return { ...result(code), models: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function statusCode(status: number): ProviderResultCode | undefined {
  if (status >= 200 && status < 300) {
    return "VALID";
  }
  if (status === 401 || status === 403) {
    return "PROVIDER_UNAUTHORIZED";
  }
  if (status === 429) {
    return "PROVIDER_RATE_LIMITED";
  }
  if (status >= 500) {
    return "PROVIDER_UNAVAILABLE";
  }
  return "PROVIDER_REQUEST_FAILED";
}

const MAX_DISCOVERY_RESPONSE_BYTES = 1024 * 1024;

function requestHeaders(
  provider: ProviderType,
  credential: string | undefined,
  settings: ProviderConnectionSettings,
): HeadersInit {
  const headers: Record<string, string> = { accept: "application/json" };
  if (provider === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (credential) {
      headers["x-api-key"] = credential;
    }
  } else if (provider === "gemini") {
    if (credential) {
      headers["x-goog-api-key"] = credential;
    }
  } else if (provider === "openai") {
    if (credential) {
      headers.authorization = `Bearer ${credential}`;
    }
    if (settings.organization) {
      headers["OpenAI-Organization"] = settings.organization;
    }
  }
  return headers;
}

function discoveryUrl(provider: ProviderType, configuredBaseUrl: string | null): string {
  const baseUrl = resolveBaseUrl(provider, configuredBaseUrl);
  return provider === "ollama" ? `${baseUrl}/api/tags` : `${baseUrl}/models`;
}

function cleanModelId(value: string, provider: ProviderType): string | undefined {
  const modelId = (provider === "gemini" ? value.replace(/^models\//, "") : value).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(modelId)) {
    return undefined;
  }
  return modelId;
}

function parseModels(provider: ProviderType, payload: unknown): DiscoveredModel[] | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }

  const rawModels =
    provider === "openai" || provider === "anthropic"
      ? payload.data
      : provider === "gemini" || provider === "ollama"
        ? payload.models
        : undefined;
  if (!Array.isArray(rawModels)) {
    return undefined;
  }

  const models: DiscoveredModel[] = [];
  const seen = new Set<string>();
  for (const entry of rawModels) {
    if (!isRecord(entry)) {
      continue;
    }
    const rawId = asString(provider === "gemini" ? entry.name : (entry.id ?? entry.name));
    if (!rawId) {
      continue;
    }
    const modelId = cleanModelId(rawId, provider);
    if (!modelId || seen.has(modelId)) {
      continue;
    }
    seen.add(modelId);

    const rawDisplayName = asString(entry.displayName ?? entry.display_name) ?? modelId;
    const displayName = rawDisplayName.trim().slice(0, 200);
    models.push({
      modelId,
      displayName: displayName || modelId,
      capabilities: { ...DEFAULT_MODEL_CAPABILITIES },
    });
  }

  return models.slice(0, 500);
}

async function readLimitedBody(response: Response): Promise<string | undefined> {
  const declaredLength = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_DISCOVERY_RESPONSE_BYTES) {
    return undefined;
  }
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > MAX_DISCOVERY_RESPONSE_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  return Buffer.concat(chunks).toString("utf8");
}

function networkFailure(error: unknown): ProviderResultCode {
  if (error instanceof Error && error.name === "TimeoutError") {
    return "PROVIDER_TIMEOUT";
  }
  return "PROVIDER_UNAVAILABLE";
}

export async function discoverModels(
  request: ProviderRequest,
  fetchImpl: ProviderFetch = fetch,
): Promise<ProviderDiscoveryResult> {
  if (!PROVIDER_DEFAULTS[request.provider].discoverySupported) {
    return discoveryFailure("DISCOVERY_UNSUPPORTED");
  }

  const timeoutSeconds =
    request.settings.timeoutSeconds ?? PROVIDER_DEFAULTS[request.provider].timeoutSeconds;
  let response: Response;
  try {
    response = await fetchImpl(discoveryUrl(request.provider, request.configuredBaseUrl), {
      method: "GET",
      redirect: "error",
      headers: requestHeaders(request.provider, request.credential, request.settings),
      signal: AbortSignal.timeout(timeoutSeconds * 1000),
    });
  } catch (error) {
    return discoveryFailure(networkFailure(error));
  }

  const code = statusCode(response.status) ?? "PROVIDER_REQUEST_FAILED";
  if (code !== "VALID") {
    return discoveryFailure(code);
  }

  const body = await readLimitedBody(response);
  if (body === undefined) {
    return discoveryFailure("PROVIDER_INVALID_RESPONSE");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return discoveryFailure("PROVIDER_INVALID_RESPONSE");
  }

  const models = parseModels(request.provider, payload);
  if (!models) {
    return discoveryFailure("PROVIDER_INVALID_RESPONSE");
  }

  return { ...result("VALID"), models };
}

export async function validateConnection(
  request: ProviderRequest,
  fetchImpl: ProviderFetch = fetch,
): Promise<ProviderValidationResult> {
  const discovery = await discoverModels(request, fetchImpl);
  return {
    ok: discovery.ok,
    code: discovery.code,
    message: discovery.message,
  };
}
