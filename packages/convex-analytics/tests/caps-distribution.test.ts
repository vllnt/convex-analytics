/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("documented read cap: distribution", () => {
  it("distribution reads at most 50,000 events, oldest first, and flags only more", async () => {
    const t = initConvexTest();
    const read = () =>
      t.query(api.queries.distribution, {
        scope: "s", name: "d", measure: "m", buckets: [10], range: { to: D(3) },
      });
    await insertEvents(t, "d", 50000, D(1), () => ({ props: { m: 1 } }));
    expect(await read()).toEqual({
      bins: [{ upper: 10, count: 50000 }], overflow: 0, count: 50000, sum: 50000, truncated: false,
    });
    // One newer event with m=100: the cap leaves it out and says so.
    await insertEvents(t, "d", 1, D(2), () => ({ props: { m: 100 } }));
    expect(await read()).toEqual({
      bins: [{ upper: 10, count: 50000 }], overflow: 0, count: 50000, sum: 50000, truncated: true,
    });
  }, 300000);
});
