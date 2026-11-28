/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest, insertRollups } from "./test-helpers.js";

const START = Date.UTC(2000, 0, 1);
const DAY = 24 * 60 * 60 * 1000;
/** One total row per day bucket, counting `n`. */
const total = (n: number) => () => [{ dim: "", val: "", count: n }];

describe("documented read cap: 10,000 rollup rows for timeseries", () => {
  it("returns at most 10,000 buckets, oldest first, and flags only more", async () => {
    const t = initConvexTest();
    await insertRollups(t, "e", 10000, START, total(1));
    const read = (range: { from?: number; to?: number }) =>
      t.query(api.queries.timeseries, { scope: "s", name: "e", granularity: "day", range });

    // Under the cap: a range over 3 buckets returns all of them.
    expect(await read({ from: START, to: START + 2 * DAY })).toEqual({
      points: [0, 1, 2].map((i) => ({ bucket: START + i * DAY, count: 1 })),
      truncated: false,
    });

    // Exactly at the cap: every bucket is returned and nothing is flagged.
    const atCap = await read({});
    expect(atCap.truncated).toBe(false);
    expect(atCap.points).toHaveLength(10000);
    expect(atCap.points[0]).toEqual({ bucket: START, count: 1 });
    expect(atCap.points[9999]).toEqual({ bucket: START + 9999 * DAY, count: 1 });

    // One newer bucket counting 5: the cap leaves it out and says so; the rest stay complete.
    await insertRollups(t, "e", 1, START + 10000 * DAY, total(5));
    const over = await read({});
    expect(over.truncated).toBe(true);
    expect(over.points).toHaveLength(10000);
    expect(over.points[0]).toEqual({ bucket: START, count: 1 });
    expect(over.points[9999]).toEqual({ bucket: START + 9999 * DAY, count: 1 });
    expect(over.points.every((p) => p.count === 1)).toBe(true);
  }, 300000);
});
