import { describe, expect, it } from "vitest";
import { discoverModels, type ProviderFetch } from "../src/providers/adapters.ts";
import type { ProviderType } from "../src/providers/settings.ts";

interface FetchCall {
  url: string;
  headers: Record<string, string>;
  redirect?: RequestRedirect;
}

function response(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureFetch(calls: FetchCall[], payload: unknown, status = 200): ProviderFetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    const initHeaders = init?.headers as Record<string, string> | undefined;
    if (initHeaders) {
      for (const [key, value] of Object.entries(initHeaders)) {
        headers[key.toLowerCase()] = value;
      }
    }
    calls.push({
      url: String(input),
      headers,
      redirect: init?.redirect as RequestRedirect | undefined,
    });
    return response(payload, status);
  }) as ProviderFetch;
}

describe("provider discovery adapters", () => {
  it("parses models and applies credentials for each provider", async () => {
    const cases: Array<{
      provider: ProviderType;
      configuredBaseUrl: string | null;
      credential?: string;
      url: string;
      payload: unknown;
      header: [string, string];
      modelId: string;
      displayName: string;
    }> = [
      {
        provider: "anthropic",
        configuredBaseUrl: null,
        credential: "claude-secret",
        url: "https://api.anthropic.com/v1/models",
        payload: { data: [{ id: "claude-3-5-sonnet", display_name: "Claude 3.5 Sonnet" }] },
        header: ["x-api-key", "claude-secret"],
        modelId: "claude-3-5-sonnet",
        displayName: "Claude 3.5 Sonnet",
      },
      {
        provider: "gemini",
        configuredBaseUrl: null,
        credential: "gemini-secret",
        url: "https://generativelanguage.googleapis.com/v1beta/models",
        payload: { models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" }] },
        header: ["x-goog-api-key", "gemini-secret"],
        modelId: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
      },
      {
        provider: "openai",
        configuredBaseUrl: null,
        credential: "openai-secret",
        url: "https://api.openai.com/v1/models",
        payload: { data: [{ id: "gpt-5" }] },
        header: ["authorization", "Bearer openai-secret"],
        modelId: "gpt-5",
        displayName: "gpt-5",
      },
      {
        provider: "ollama",
        configuredBaseUrl: "http://127.0.0.1:11434",
        url: "http://127.0.0.1:11434/api/tags",
        payload: { models: [{ name: "gemma3:270m" }] },
        header: ["accept", "application/json"],
        modelId: "gemma3:270m",
        displayName: "gemma3:270m",
      },
    ];

    for (const testCase of cases) {
      const calls: FetchCall[] = [];
      const result = await discoverModels(
        {
          provider: testCase.provider,
          configuredBaseUrl: testCase.configuredBaseUrl,
          credential: testCase.credential,
          settings: {},
        },
        captureFetch(calls, testCase.payload),
      );

      expect(result.ok).toBe(true);
      expect(result.code).toBe("VALID");
      expect(calls[0]?.url).toBe(testCase.url);
      expect(calls[0]?.redirect).toBe("error");
      expect(calls[0]?.headers[testCase.header[0]]).toBe(testCase.header[1]);
      expect(result.models[0]).toMatchObject({
        modelId: testCase.modelId,
        displayName: testCase.displayName,
        capabilities: { streaming: true, toolCalls: true, structuredOutput: false },
      });
    }
  });

  it("maps provider errors to safe codes and messages", async () => {
    const unauthorized = await discoverModels(
      {
        provider: "openai",
        configuredBaseUrl: null,
        credential: "sk-secret",
        settings: {},
      },
      captureFetch([], { error: { message: "sk-secret was rejected" } }, 401),
    );
    expect(unauthorized.code).toBe("PROVIDER_UNAUTHORIZED");
    expect(unauthorized.message).not.toContain("sk-secret");

    const invalid = await discoverModels(
      { provider: "openai", configuredBaseUrl: null, credential: "sk-secret", settings: {} },
      captureFetch([], { unexpected: true }),
    );
    expect(invalid.code).toBe("PROVIDER_INVALID_RESPONSE");
  });

  it("sends the OpenAI organization setting when configured", async () => {
    const calls: FetchCall[] = [];
    await discoverModels(
      {
        provider: "openai",
        configuredBaseUrl: null,
        credential: "openai-secret",
        settings: { organization: "org-123" },
      },
      captureFetch(calls, { data: [{ id: "gpt-5" }] }),
    );

    expect(calls[0]?.headers["openai-organization"]).toBe("org-123");
  });

  it("rejects oversized provider responses", async () => {
    const result = await discoverModels(
      { provider: "openai", configuredBaseUrl: null, credential: "sk-secret", settings: {} },
      captureFetch([], "x".repeat(1024 * 1024 + 1)),
    );
    expect(result.code).toBe("PROVIDER_INVALID_RESPONSE");
  });

  it("classifies fetch timeouts", async () => {
    const fetchImpl = (async () => {
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    }) as ProviderFetch;

    const result = await discoverModels(
      { provider: "ollama", configuredBaseUrl: "http://127.0.0.1:11434", settings: {} },
      fetchImpl,
    );
    expect(result.code).toBe("PROVIDER_TIMEOUT");
  });
});
