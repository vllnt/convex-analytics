/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("documented read cap: distribution", () => {
  // Convex's per-function limits are on, so a cap above them fails here as it would in production.
  it("distribution reads at most 30,000 events, oldest first, and flags only more", async () => {
    const t = initConvexTest({ transactionLimits: true });
    const read = () =>
      t.query(api.queries.distribution, {
        scope: "s", name: "d", measure: "m", buckets: [10], range: { to: D(3) },
      });
    await insertEvents(t, "d", 30000, D(1), () => ({ props: { m: 1 } }));
    expect(await read()).toEqual({
      bins: [{ upper: 10, count: 30000 }], overflow: 0, count: 30000, sum: 30000, truncated: false,
    });
    // Newer events with m=100, enough to pass Convex's 32,000-document read limit: the cap
    // leaves them out and says so instead of failing.
    await insertEvents(t, "d", 3000, D(2), () => ({ props: { m: 100 } }));
    expect(await read()).toEqual({
      bins: [{ upper: 10, count: 30000 }], overflow: 0, count: 30000, sum: 30000, truncated: true,
    });
  }, 300000);
});
