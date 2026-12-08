/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("documented read cap: distribution", () => {
  // Convex's per-function limits are on, so a cap above them fails here as it would in production.
  it("distribution reads at most 30,000 events, oldest first, and flags only more", async () => {
    const t = initConvexTest({ transactionLimits: true });
    const read = () =>
      t.query(api.queries.distribution, {
        buckets: [10],
        measure: "m",
        name: "d",
        range: { to: D(3) },
        scope: "s",
      });
    await insertEvents(t, { count: 30_000, name: "d", start: D(1) }, () => ({
      props: { m: 1 },
    }));
    expect(await read()).toEqual({
      bins: [{ count: 30_000, upper: 10 }],
      count: 30_000,
      overflow: 0,
      sum: 30_000,
      truncated: false,
    });
    // Newer events with m=100, enough to pass Convex's 32,000-document read limit: the cap
    // leaves them out and says so instead of failing.
    await insertEvents(t, { count: 3000, name: "d", start: D(2) }, () => ({
      props: { m: 100 },
    }));
    expect(await read()).toEqual({
      bins: [{ count: 30_000, upper: 10 }],
      count: 30_000,
      overflow: 0,
      sum: 30_000,
      truncated: true,
    });
  }, 300_000);
});
