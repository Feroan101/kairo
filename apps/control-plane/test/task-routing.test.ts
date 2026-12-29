import { describe, expect, it } from "vitest";
import { analyzeTask, scoreModelCandidate } from "../src/executions/routing.ts";

describe("task routing analysis", () => {
  it("classifies coding work and derives capability requirements", () => {
    const analysis = analyzeTask("Fix a bug in the repository and run the tests");
    expect(analysis.kind).toBe("coding");
    expect(analysis.requiresTools).toBe(true);
    expect(analysis.requiredCapabilities).toContain("tools");
    expect(analysis.requiredCapabilities).toContain("streaming");
  });

  it("classifies research work and requests structured output", () => {
    const analysis = analyzeTask("Research and compare three providers, return structured JSON");
    expect(analysis.kind).toBe("research");
    expect(analysis.requiredCapabilities).toContain("structured_output");
  });

  it("scores models by capability fit and connection health", () => {
    const analysis = analyzeTask("Implement and test a new API endpoint");
    const base = {
      provider: "provider-a",
      model: "model-a",
      displayName: "Model A",
      providerConnectionId: "11111111-1111-4111-8111-111111111111",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: false },
    };
    const capable = scoreModelCandidate(base, analysis, "active", "valid");
    const incapable = scoreModelCandidate(
      {
        ...base,
        model: "model-b",
        capabilities: { streaming: false, toolCalls: false, structuredOutput: false },
      },
      analysis,
      "active",
      "valid",
    );

    expect(capable.score).toBeGreaterThan(incapable.score);
    expect(capable.reason).toContain("supports tool calls");
    expect(incapable.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("does not support tool calls"),
        expect.stringContaining("does not support streaming"),
      ]),
    );
  });

  it("records structured incompatibilities without warning-string heuristics", () => {
    const analysis = analyzeTask("Research and compare three providers, return structured JSON");
    const base = {
      provider: "provider-a",
      model: "model-a",
      displayName: "Model A",
      providerConnectionId: "11111111-1111-4111-8111-111111111111",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: false },
    };
    const candidate = scoreModelCandidate(base, analysis, "active", "valid");
    expect(candidate.incompatibilities).toEqual([
      "Model does not advertise structured output support.",
    ]);
    expect(candidate.warnings).toEqual(candidate.incompatibilities);
    expect(scoreModelCandidate(base, analysis, "disabled", "invalid").incompatibilities).toEqual([
      "Provider connection is disabled.",
      "Provider connection validation failed.",
      "Model does not advertise structured output support.",
    ]);
  });

  it("penalizes invalid provider connections", () => {
    const analysis = analyzeTask("Write a short summary");
    const base = {
      provider: "provider-a",
      model: "model-a",
      displayName: "Model A",
      providerConnectionId: "11111111-1111-4111-8111-111111111111",
      capabilities: { streaming: true, toolCalls: true, structuredOutput: true },
    };
    expect(scoreModelCandidate(base, analysis, "active", "invalid").score).toBeLessThan(
      scoreModelCandidate(base, analysis, "active", "valid").score,
    );
  });
});
