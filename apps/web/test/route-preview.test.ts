import { describe, expect, it } from "vitest";
import type { TaskRouteResult } from "../src/api/types";
import {
  buildDispatchTraceProps,
  isDispatchPreviewEligible,
  ROUTE_PREVIEW_MIN_LENGTH,
  resolveRoutingTraceState,
} from "../src/lib/route-preview";

function makeRoute(kind: TaskRouteResult["taskKind"] = "research"): TaskRouteResult {
  return {
    mode: "automatic",
    taskKind: kind,
    analysis: {
      kind,
      complexity: "moderate",
      requiresTools: true,
      estimatedContextTokens: 1200,
      requiredCapabilities: ["tools"],
    },
    agent: { id: "agent-1", name: "Researcher", status: "active" },
    provider: "openai",
    model: "gpt-4.1",
    providerConnectionId: "conn-1",
    primary: {
      provider: "openai",
      model: "gpt-4.1",
      displayName: "GPT-4.1",
      providerConnectionId: "conn-1",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
      score: 90,
      reason: "Best match",
      incompatibilities: [],
      warnings: [],
    },
    fallbacks: [],
    reason: "Matched",
    compatible: true,
    warnings: [],
  };
}

const NOOP_RETRY = () => {};

describe("isDispatchPreviewEligible", () => {
  it("enables preview only at or above the 3-character threshold for debounced tasks", () => {
    expect(ROUTE_PREVIEW_MIN_LENGTH).toBe(3);
    expect(
      isDispatchPreviewEligible({
        token: "tok",
        orgId: "org-1",
        debouncedTask: "",
        override: null,
      }),
    ).toBe(false);
    expect(
      isDispatchPreviewEligible({
        token: "tok",
        orgId: "org-1",
        debouncedTask: "ab",
        override: null,
      }),
    ).toBe(false);
    expect(
      isDispatchPreviewEligible({
        token: "tok",
        orgId: "org-1",
        debouncedTask: "abc",
        override: null,
      }),
    ).toBe(true);
  });

  it("disables preview when unauthenticated, missing orgId, or loading override is active", () => {
    expect(
      isDispatchPreviewEligible({
        token: null,
        orgId: "org-1",
        debouncedTask: "research topic",
        override: null,
      }),
    ).toBe(false);
    expect(
      isDispatchPreviewEligible({
        token: "tok",
        orgId: "",
        debouncedTask: "research topic",
        override: null,
      }),
    ).toBe(false);
    expect(
      isDispatchPreviewEligible({
        token: "tok",
        orgId: "org-1",
        debouncedTask: "research topic",
        override: "loading",
      }),
    ).toBe(false);
  });
});

describe("dispatch preview state priority (no stale route shown)", () => {
  const cachedRoute = makeRoute("research");

  function traceViewFor(input: {
    previewEnabled: boolean;
    query: {
      data: TaskRouteResult | undefined;
      isPending: boolean;
      isFetching: boolean;
      isError: boolean;
    };
    override: string | null;
    task: string;
  }) {
    const props = buildDispatchTraceProps({ ...input, onRetry: NOOP_RETRY });
    return { props, view: resolveRoutingTraceState(props) };
  }

  it("renders ready route for a loaded eligible task", () => {
    const { props, view } = traceViewFor({
      previewEnabled: true,
      query: { data: cachedRoute, isPending: false, isFetching: false, isError: false },
      override: null,
      task: "Research Postgres row-level security",
    });
    expect(props.route).toBe(cachedRoute);
    expect(view.status).toBe("ready");
    if (view.status === "ready") expect(view.route).toBe(cachedRoute);
  });

  it("shows threshold message instead of stale route when task is shortened below 3 characters", () => {
    const previewEnabled = isDispatchPreviewEligible({
      token: "tok",
      orgId: "org-1",
      debouncedTask: "re",
      override: null,
    });
    expect(previewEnabled).toBe(false);

    const { props, view } = traceViewFor({
      previewEnabled,
      query: {
        data: cachedRoute,
        isPending: true,
        isFetching: true,
        isError: false,
      },
      override: null,
      task: "re",
    });
    expect(props.route).toBeUndefined();
    expect(view.status).toBe("too-short");
    expect(view.route).toBeUndefined();
    expect(view.error).toBe(null);
  });

  it("prioritizes short raw taskText over cached route during the debounce window", () => {
    const view = resolveRoutingTraceState({
      route: cachedRoute,
      loading: false,
      error: null,
      taskText: "ab",
    });
    expect(view.status).toBe("too-short");
    expect(view.route).toBeUndefined();
  });

  it("shows empty prompt instead of cached route when task is cleared or whitespace-only", () => {
    for (const task of ["", "   "]) {
      const { props, view } = traceViewFor({
        previewEnabled: false,
        query: { data: cachedRoute, isPending: false, isFetching: false, isError: false },
        override: null,
        task,
      });
      expect(props.route).toBeUndefined();
      expect(view.status).toBe("empty");
      expect(view.route).toBeUndefined();
    }
  });

  it("prioritizes loading state over cached route for loading override and query loading transitions", () => {
    const overrideCase = traceViewFor({
      previewEnabled: false,
      query: { data: cachedRoute, isPending: false, isFetching: true, isError: false },
      override: "loading",
      task: "Research Postgres row-level security",
    });
    expect(overrideCase.props.route).toBeUndefined();
    expect(overrideCase.props.loading).toBe(true);
    expect(overrideCase.view.status).toBe("loading");
    expect(overrideCase.view.route).toBeUndefined();

    for (const query of [
      { data: cachedRoute, isPending: true, isFetching: true, isError: false },
      { data: cachedRoute, isPending: false, isFetching: true, isError: false },
    ]) {
      const { view } = traceViewFor({
        previewEnabled: true,
        query,
        override: null,
        task: "Build a new React component",
      });
      expect(view.status).toBe("loading");
      expect(view.route).toBeUndefined();
    }

    const directPropsView = resolveRoutingTraceState({
      route: cachedRoute,
      loading: true,
      error: null,
      taskText: "Research Postgres",
    });
    expect(directPropsView.status).toBe("loading");
    expect(directPropsView.route).toBeUndefined();
  });

  it("prioritizes error over cached route data", () => {
    const direct = resolveRoutingTraceState({
      route: cachedRoute,
      loading: false,
      error: "Preview failed",
      taskText: "Research Postgres",
    });
    expect(direct.status).toBe("error");
    expect(direct.route).toBeUndefined();

    const overrideCase = traceViewFor({
      previewEnabled: true,
      query: { data: cachedRoute, isPending: false, isFetching: false, isError: false },
      override: "error",
      task: "Research Postgres",
    });
    expect(overrideCase.props.error).toBe("Preview unavailable");
    expect(overrideCase.view.status).toBe("error");
    expect(overrideCase.view.route).toBeUndefined();

    const queryError = traceViewFor({
      previewEnabled: true,
      query: { data: cachedRoute, isPending: false, isFetching: false, isError: true },
      override: null,
      task: "Research Postgres",
    });
    expect(queryError.view.status).toBe("error");
    expect(queryError.view.route).toBeUndefined();
  });

  it("keeps demo empty override in empty state even when task text is non-empty", () => {
    const { props, view } = traceViewFor({
      previewEnabled: true,
      query: { data: cachedRoute, isPending: false, isFetching: false, isError: false },
      override: "empty",
      task: "Research Postgres",
    });
    expect(props.route).toBeUndefined();
    expect(props.loading).toBe(false);
    expect(props.error).toBe(null);
    expect(view.status).toBe("empty");
  });
});
