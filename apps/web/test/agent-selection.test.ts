import { describe, expect, it } from "vitest";
import type { Agent, ProviderConnection } from "../src/api/types";
import {
  hydrateAgentSelection,
  type ManualSelection,
  resolveAgentParamHydration,
} from "../src/lib/agent-config";

function makeConnection(
  id: string,
  type: ProviderConnection["type"],
  status: ProviderConnection["status"] = "active",
): ProviderConnection {
  return {
    id,
    organizationId: "org-1",
    type,
    name: id,
    status,
    baseUrlConfigured: false,
    hasCredential: true,
    settings: {},
    validationStatus: "valid",
    validationCode: null,
    discoveredModelCount: 1,
    lastValidatedAt: null,
    credentialUpdatedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeAgent(id: string, configuration: Record<string, unknown>): Agent {
  return {
    id,
    organizationId: "org-1",
    createdByUserId: null,
    name: `Agent ${id}`,
    description: null,
    status: "active",
    configuration,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("hydrateAgentSelection", () => {
  const connections = [
    makeConnection("conn-openai-1", "openai"),
    makeConnection("conn-openai-2", "openai"),
    makeConnection("conn-anthropic", "anthropic"),
    makeConnection("conn-ollama-disabled", "ollama", "disabled"),
  ];

  it("hydrates all five manual fields preferring an explicit providerConnectionId", () => {
    const agent = makeAgent("agent-1", {
      modelProvider: "openai",
      model: "gpt-4.1",
      providerConnectionId: "conn-openai-2",
    });
    expect(hydrateAgentSelection(agent, connections)).toEqual({
      enabled: true,
      agentId: "agent-1",
      provider: "openai",
      model: "gpt-4.1",
      providerConnectionId: "conn-openai-2",
    });
  });

  it("falls back to first active connection of modelProvider when explicit connection is inactive or missing", () => {
    const inactiveExplicit = makeAgent("agent-2", {
      modelProvider: "openai",
      model: "gpt-4o",
      providerConnectionId: "conn-ollama-disabled",
    });
    expect(hydrateAgentSelection(inactiveExplicit, connections).providerConnectionId).toBe(
      "conn-openai-1",
    );

    const missingExplicit = makeAgent("agent-3", {
      modelProvider: "anthropic",
      model: "claude-sonnet-4",
      providerConnectionId: "conn-does-not-exist",
    });
    expect(hydrateAgentSelection(missingExplicit, connections)).toEqual({
      enabled: true,
      agentId: "agent-3",
      provider: "anthropic",
      model: "claude-sonnet-4",
      providerConnectionId: "conn-anthropic",
    });
  });

  it("uses modelProvider type when matching active connections by type", () => {
    const agent = makeAgent("agent-4", {
      modelProvider: "openai",
      model: "o4-mini",
    });
    expect(hydrateAgentSelection(agent, connections)).toEqual({
      enabled: true,
      agentId: "agent-4",
      provider: "openai",
      model: "o4-mini",
      providerConnectionId: "conn-openai-1",
    });
  });

  it("preserves provider and model strings even before connections finish loading", () => {
    const agent = makeAgent("agent-5", {
      modelProvider: "gemini",
      model: "gemini-2.5-pro",
      providerConnectionId: "conn-gemini-future",
    });
    expect(hydrateAgentSelection(agent, [])).toEqual({
      enabled: true,
      agentId: "agent-5",
      provider: "gemini",
      model: "gemini-2.5-pro",
      providerConnectionId: "",
    });
  });

  it("handles missing agent config fields and overrides without throwing", () => {
    const bare = makeAgent("agent-6", {});
    expect(hydrateAgentSelection(bare, connections)).toEqual({
      enabled: true,
      agentId: "agent-6",
      provider: "",
      model: "",
      providerConnectionId: "",
    });

    const candidateOverride = hydrateAgentSelection(bare, connections, {
      provider: "anthropic",
      model: "claude-opus-4",
    });
    expect(candidateOverride.provider).toBe("anthropic");
    expect(candidateOverride.model).toBe("claude-opus-4");
    expect(candidateOverride.providerConnectionId).toBe("conn-anthropic");
  });
});

describe("resolveAgentParamHydration (?agent= deep links)", () => {
  const connections = [
    makeConnection("conn-anthropic", "anthropic"),
    makeConnection("conn-openai", "openai"),
  ];
  const agentA = makeAgent("agent-a", {
    modelProvider: "anthropic",
    model: "claude-sonnet-4",
  });
  const agentB = makeAgent("agent-b", {
    modelProvider: "openai",
    model: "gpt-4.1",
    providerConnectionId: "conn-openai",
  });
  const agentList = [agentA, agentB];

  it("waits for pending agent and provider queries without consuming the param", () => {
    expect(
      resolveAgentParamHydration({
        agentParam: "agent-a",
        lastAppliedParam: null,
        agentsPending: true,
        providersPending: false,
        agentList: [],
        connectionList: [],
      }),
    ).toEqual({ apply: false, nextAppliedParam: null });

    expect(
      resolveAgentParamHydration({
        agentParam: "agent-a",
        lastAppliedParam: null,
        agentsPending: false,
        providersPending: true,
        agentList,
        connectionList: [],
      }),
    ).toEqual({ apply: false, nextAppliedParam: null });
  });

  it("hydrates all manual fields once queries settle", () => {
    const result = resolveAgentParamHydration({
      agentParam: "agent-a",
      lastAppliedParam: null,
      agentsPending: false,
      providersPending: false,
      agentList,
      connectionList: connections,
    });
    expect(result).toEqual({
      apply: true,
      nextAppliedParam: "agent-a",
      selection: {
        enabled: true,
        agentId: "agent-a",
        provider: "anthropic",
        model: "claude-sonnet-4",
        providerConnectionId: "conn-anthropic",
      },
    });
  });

  it("does not overwrite subsequent user manual edits on agents/providers refetch", () => {
    const initial = resolveAgentParamHydration({
      agentParam: "agent-a",
      lastAppliedParam: null,
      agentsPending: false,
      providersPending: false,
      agentList,
      connectionList: connections,
    });
    if (!initial.apply) throw new Error("Expected initial hydration to apply");

    const userEdited: ManualSelection = {
      enabled: true,
      agentId: "agent-b",
      provider: "openai",
      model: "gpt-4o-mini",
      providerConnectionId: "conn-openai",
    };

    const refreshedAgentList = [
      { ...agentA, updatedAt: "2026-02-01T00:00:00.000Z" },
      { ...agentB, updatedAt: "2026-02-01T00:00:00.000Z" },
    ];
    const refetchResult = resolveAgentParamHydration({
      agentParam: "agent-a",
      lastAppliedParam: initial.nextAppliedParam,
      agentsPending: false,
      providersPending: false,
      agentList: refreshedAgentList,
      connectionList: [...connections],
    });
    expect(refetchResult).toEqual({ apply: false, nextAppliedParam: "agent-a" });
    expect(userEdited.agentId).toBe("agent-b");

    const duringBackgroundRefetch = resolveAgentParamHydration({
      agentParam: "agent-a",
      lastAppliedParam: initial.nextAppliedParam,
      agentsPending: true,
      providersPending: false,
      agentList: refreshedAgentList,
      connectionList: connections,
    });
    expect(duringBackgroundRefetch.apply).toBe(false);
  });

  it("re-arms when the URL param is cleared or switched to another agent", () => {
    const cleared = resolveAgentParamHydration({
      agentParam: null,
      lastAppliedParam: "agent-a",
      agentsPending: false,
      providersPending: false,
      agentList,
      connectionList: connections,
    });
    expect(cleared).toEqual({ apply: false, nextAppliedParam: null });

    const switched = resolveAgentParamHydration({
      agentParam: "agent-b",
      lastAppliedParam: "agent-a",
      agentsPending: false,
      providersPending: false,
      agentList,
      connectionList: connections,
    });
    expect(switched.apply).toBe(true);
    if (switched.apply) expect(switched.selection.agentId).toBe("agent-b");

    const backToA = resolveAgentParamHydration({
      agentParam: "agent-a",
      lastAppliedParam: cleared.nextAppliedParam,
      agentsPending: false,
      providersPending: false,
      agentList,
      connectionList: connections,
    });
    expect(backToA.apply).toBe(true);
  });

  it("consumes unknown agent ids only after queries are no longer pending", () => {
    const result = resolveAgentParamHydration({
      agentParam: "missing-agent",
      lastAppliedParam: null,
      agentsPending: false,
      providersPending: false,
      agentList,
      connectionList: connections,
    });
    expect(result).toEqual({ apply: false, nextAppliedParam: "missing-agent" });

    const laterRefetchWithNewAgent = resolveAgentParamHydration({
      agentParam: "missing-agent",
      lastAppliedParam: result.nextAppliedParam,
      agentsPending: false,
      providersPending: false,
      agentList: [
        ...agentList,
        makeAgent("missing-agent", { modelProvider: "openai", model: "gpt-4.1" }),
      ],
      connectionList: connections,
    });
    expect(laterRefetchWithNewAgent.apply).toBe(false);
  });
});
