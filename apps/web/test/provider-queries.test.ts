import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import {
  invalidateDiscoveredModels,
  providerModelsQueryKey,
  providersQueryKey,
} from "../src/lib/provider-queries";

interface ModelsPayload {
  models: string[];
}

function isInvalidated(qc: QueryClient, key: readonly unknown[]): boolean {
  const state = qc.getQueryState(key);
  if (!state) throw new Error(`Missing query state for ${JSON.stringify(key)}`);
  return state.isInvalidated;
}

describe("provider query keys and model discovery invalidation", () => {
  const clients: QueryClient[] = [];

  function createClient(): QueryClient {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    return client;
  }

  afterEach(() => {
    for (const client of clients.splice(0)) client.clear();
  });

  it("builds keys identical to ModelsWidget, Workspace, Agents, and AgentDetail consumers", () => {
    expect(providersQueryKey("org-1")).toEqual(["providers", "org-1"]);
    expect(providerModelsQueryKey("org-1", "conn-1")).toEqual([
      "provider-models",
      "org-1",
      "conn-1",
    ]);
    expect(providerModelsQueryKey("org-1", undefined)).toEqual([
      "provider-models",
      "org-1",
      undefined,
    ]);
  });

  it("invalidates org providers and the discovered connection's models without touching others", async () => {
    const qc = createClient();
    const staleTime = 30_000;

    await qc.prefetchQuery({
      queryKey: providersQueryKey("org-1"),
      queryFn: async () => ({ connections: ["conn-1", "conn-2"] }),
      staleTime,
    });
    await qc.prefetchQuery({
      queryKey: providersQueryKey("org-2"),
      queryFn: async () => ({ connections: ["conn-3"] }),
      staleTime,
    });
    await qc.prefetchQuery({
      queryKey: providerModelsQueryKey("org-1", "conn-1"),
      queryFn: async (): Promise<ModelsPayload> => ({ models: ["old-model"] }),
      staleTime,
    });
    await qc.prefetchQuery({
      queryKey: providerModelsQueryKey("org-1", "conn-2"),
      queryFn: async (): Promise<ModelsPayload> => ({ models: ["other-conn-model"] }),
      staleTime,
    });
    await qc.prefetchQuery({
      queryKey: providerModelsQueryKey("org-2", "conn-3"),
      queryFn: async (): Promise<ModelsPayload> => ({ models: ["other-org-model"] }),
      staleTime,
    });

    expect(isInvalidated(qc, providerModelsQueryKey("org-1", "conn-1"))).toBe(false);

    await invalidateDiscoveredModels(qc, "org-1", "conn-1");

    expect(isInvalidated(qc, providersQueryKey("org-1"))).toBe(true);
    expect(isInvalidated(qc, providerModelsQueryKey("org-1", "conn-1"))).toBe(true);
    expect(isInvalidated(qc, providerModelsQueryKey("org-1", "conn-2"))).toBe(false);
    expect(isInvalidated(qc, providersQueryKey("org-2"))).toBe(false);
    expect(isInvalidated(qc, providerModelsQueryKey("org-2", "conn-3"))).toBe(false);
  });

  it("immediately refetches an active mounted model query (ModelsWidget staleTime 30s) after discovery", async () => {
    const qc = createClient();
    let available = ["gpt-4.1"];
    let fetches = 0;
    const key = providerModelsQueryKey("org-1", "conn-1");

    const observer = new QueryObserver<ModelsPayload>(qc, {
      queryKey: key,
      queryFn: async () => {
        fetches += 1;
        return { models: [...available] };
      },
      staleTime: 30_000,
    });
    const unsubscribe = observer.subscribe(() => {});

    try {
      await observer.refetch();
      expect(fetches).toBe(1);
      expect(qc.getQueryData<ModelsPayload>(key)).toEqual({ models: ["gpt-4.1"] });

      available = ["gpt-4.1", "gpt-5-discovered"];
      await invalidateDiscoveredModels(qc, "org-1", "conn-1");

      expect(fetches).toBe(2);
      expect(qc.getQueryData<ModelsPayload>(key)).toEqual({
        models: ["gpt-4.1", "gpt-5-discovered"],
      });
      expect(isInvalidated(qc, key)).toBe(false);
    } finally {
      unsubscribe();
    }
  });
});
