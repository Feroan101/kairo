import { describe, expect, it } from "vitest";
import { WorkerAuthAuditThrottle } from "../src/workers/audit-throttle.ts";

describe("worker auth audit throttle", () => {
  it("records at most one denial per key within the window", () => {
    const throttle = new WorkerAuthAuditThrottle(60_000);

    expect(throttle.shouldRecord("127.0.0.1:malformed", 1000)).toBe(true);
    expect(throttle.shouldRecord("127.0.0.1:malformed", 1000)).toBe(false);
    expect(throttle.shouldRecord("127.0.0.1:malformed", 60_999)).toBe(false);
    expect(throttle.shouldRecord("127.0.0.1:malformed", 61_000)).toBe(true);
    expect(throttle.shouldRecord("127.0.0.1:unknown", 61_000)).toBe(true);
  });

  it("bounds memory by evicting the oldest key", () => {
    const throttle = new WorkerAuthAuditThrottle(60_000, 2);

    expect(throttle.shouldRecord("first", 1000)).toBe(true);
    expect(throttle.shouldRecord("second", 1000)).toBe(true);
    expect(throttle.shouldRecord("third", 1000)).toBe(true);
    expect(throttle.shouldRecord("first", 1000)).toBe(true);
  });
});
