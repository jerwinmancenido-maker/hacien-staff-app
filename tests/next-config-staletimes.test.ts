import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

// #45 (instant second visit): the client router cache may reuse a dynamic
// page for 30 s, so a repeat visit renders instantly instead of re-fetching.
// If this value regresses to 0/unset, every navigation re-fetches.
describe("next.config — staleTimes (#45)", () => {
  it("reuses dynamic pages from the client router cache for 30 seconds", () => {
    expect(nextConfig.experimental?.staleTimes?.dynamic).toBe(30);
  });

  it("leaves the static prefetch window at the framework default", () => {
    expect(nextConfig.experimental?.staleTimes?.static).toBeUndefined();
  });
});
