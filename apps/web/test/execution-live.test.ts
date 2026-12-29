import { describe, expect, it } from "vitest";
import type { Execution, ExecutionEvent } from "../src/api/types";
import {
  buildExecutionLiveUrl,
  mergeExecutionEvents,
  parseExecutionLiveMessage,
  reconnectDelayMs,
} from "../src/lib/execution-live";

const EXECUTION_ID = "33333333-3333-4333-8333-333333333331";
const ORG_ID = "11111111-4111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222221";

function sampleExecution(overrides: Partial<Execution> = {}): Execution {
  return {
    id: EXECUTION_ID,
    organizationId: ORG_ID,
    agentId: AGENT_ID,
    requestedByUserId: null,
    status: "running",
    task: "Inspect workspace",
    correlationId: null,
    startedAt: "2026-12-29T10:00:00.000Z",
    finishedAt: null,
    cancellationRequestedAt: null,
    cancellationReason: null,
    failureCode: null,
    createdAt: "2026-12-29T09:59:58.000Z",
    updatedAt: "2026-12-29T10:00:01.000Z",
    ...overrides,
  };
}

function sampleEvent(eventId: string, occurredAt: string, receivedAt = occurredAt): ExecutionEvent {
  return {
    eventId,
    type: "tool.started",
    schemaVersion: "1.0.0",
    occurredAt,
    correlationId: EXECUTION_ID,
    causationId: null,
    source: { component: "kairo-harness", instanceId: EXECUTION_ID },
    payload: { toolName: "run_command" },
    receivedAt,
  };
}

describe("buildExecutionLiveUrl", () => {
  it("converts http/https API bases to ws/wss and strips trailing slashes", () => {
    expect(buildExecutionLiveUrl("http://127.0.0.1:3000", ORG_ID, EXECUTION_ID)).toBe(
      `ws://127.0.0.1:3000/v1/organizations/${ORG_ID}/executions/${EXECUTION_ID}/live`,
    );
    expect(buildExecutionLiveUrl("https://api.kairo.example///", ORG_ID, EXECUTION_ID)).toBe(
      `wss://api.kairo.example/v1/organizations/${ORG_ID}/executions/${EXECUTION_ID}/live`,
    );
    expect(buildExecutionLiveUrl("wss://ws.kairo.example", ORG_ID, EXECUTION_ID)).toBe(
      `wss://ws.kairo.example/v1/organizations/${ORG_ID}/executions/${EXECUTION_ID}/live`,
    );
  });
});

describe("parseExecutionLiveMessage", () => {
  it("parses snapshot, event, execution, and pong frames", () => {
    const execution = sampleExecution();
    const event = sampleEvent("44444444-4444-4444-8444-444444444441", "2026-12-29T10:00:02.000Z");
    const snapshot = parseExecutionLiveMessage(
      JSON.stringify({ type: "snapshot", execution, events: [event] }),
    );
    expect(snapshot?.type).toBe("snapshot");
    if (snapshot?.type === "snapshot") {
      expect(snapshot.execution.status).toBe("running");
      expect(snapshot.events).toHaveLength(1);
    }

    expect(parseExecutionLiveMessage(JSON.stringify({ type: "event", event }))?.type).toBe("event");
    expect(parseExecutionLiveMessage(JSON.stringify({ type: "execution", execution }))?.type).toBe(
      "execution",
    );
    expect(
      parseExecutionLiveMessage(JSON.stringify({ type: "pong", at: "2026-12-29T10:00:03Z" }))?.type,
    ).toBe("pong");
  });

  it("rejects malformed JSON, unknown message types, and invalid payloads", () => {
    expect(parseExecutionLiveMessage("{not-json")).toBeNull();
    expect(parseExecutionLiveMessage("")).toBeNull();
    expect(parseExecutionLiveMessage(JSON.stringify({ type: "mystery" }))).toBeNull();
    expect(
      parseExecutionLiveMessage(
        JSON.stringify({
          type: "snapshot",
          execution: { ...sampleExecution(), status: "bogus" },
          events: [],
        }),
      ),
    ).toBeNull();
    expect(
      parseExecutionLiveMessage(
        JSON.stringify({
          type: "event",
          event: { ...sampleEvent("not-a-uuid", "2026-12-29T10:00:00Z") },
        }),
      ),
    ).toBeNull();
  });
});

describe("mergeExecutionEvents", () => {
  const first = sampleEvent("00000000-0000-4000-8000-000000000001", "2026-12-29T10:00:00.000Z");
  const second = sampleEvent("00000000-0000-4000-8000-000000000002", "2026-12-29T10:00:01.000Z");
  const third = sampleEvent("00000000-0000-4000-8000-000000000003", "2026-12-29T10:00:02.000Z");

  it("deduplicates by eventId and sorts by occurredAt then receivedAt without mutating input", () => {
    const existing = [second, first];
    const snapshot = [...existing];
    const updatedSecond = { ...second, payload: { toolName: "run_command", updated: true } };
    const merged = mergeExecutionEvents(existing, [updatedSecond, third, first]);

    expect(existing).toEqual(snapshot);
    expect(merged.map((event) => event.eventId)).toEqual([
      first.eventId,
      second.eventId,
      third.eventId,
    ]);
    expect(merged[1]).toBe(updatedSecond);
  });

  it("returns the existing array reference when incoming adds nothing", () => {
    const existing = [first, second];
    expect(mergeExecutionEvents(existing, [])).toBe(existing);
    expect(mergeExecutionEvents(existing, [first])).toBe(existing);
  });

  it("breaks ties deterministically on receivedAt and eventId", () => {
    const t = "2026-12-29T10:00:00.000Z";
    const a = sampleEvent("00000000-0000-4000-8000-00000000000a", t, "2026-12-29T10:00:01.000Z");
    const b = sampleEvent("00000000-0000-4000-8000-00000000000b", t, "2026-12-29T10:00:01.000Z");
    const c = sampleEvent("00000000-0000-4000-8000-00000000000c", t, "2026-12-29T10:00:00.500Z");
    const merged = mergeExecutionEvents([b, a], [c]);
    expect(merged.map((event) => event.eventId)).toEqual([c.eventId, a.eventId, b.eventId]);
  });
});

describe("reconnectDelayMs", () => {
  it("backs off exponentially within jitter bounds and caps at 15 seconds", () => {
    expect(reconnectDelayMs(0, () => 0)).toBe(375);
    expect(reconnectDelayMs(0, () => 1)).toBe(625);
    expect(reconnectDelayMs(2, () => 0)).toBe(1500);
    expect(reconnectDelayMs(100, () => 0)).toBe(11_250);
    expect(reconnectDelayMs(100, () => 1)).toBe(18_750);
    expect(reconnectDelayMs(-3, () => 0.5)).toBe(500);
  });
});
