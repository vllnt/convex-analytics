/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

// The backfill cap lives in caps-backfill.test.ts so the two slowest cases run on
// separate test workers.
describe("documented read caps", () => {
  it("distribution reads at most 50,000 events, oldest first", async () => {
    const t = initConvexTest();
    // 50,000 old events with m=1, then one newer event with m=100 that the cap leaves out.
    await insertEvents(t, "d", 50000, D(1), () => ({ props: { m: 1 } }));
    await insertEvents(t, "d", 1, D(2), () => ({ props: { m: 100 } }));
    const view = await t.query(api.queries.distribution, {
      scope: "s", name: "d", measure: "m", buckets: [10], range: { to: D(3) },
    });
    expect(view).toEqual({ bins: [{ upper: 10, count: 50000 }], overflow: 0, count: 50000, sum: 50000 });
  }, 300000);

  it("funnel reads at most 10,000 events per step, oldest first", async () => {
    const t = initConvexTest();
    await insertEvents(t, "a", 10001, D(1), (i) => ({ subjectRef: `u${i}` }));
    // The 10,001st subject (newest) is the only one that does step b.
    await insertEvents(t, "b", 1, D(2), () => ({ subjectRef: "u10000" }));
    const steps = await t.query(api.queries.funnel, {
      scope: "s", steps: ["a", "b"], range: { from: D(1), to: D(3) },
    });
    expect(steps).toEqual([
      { name: "a", count: 10000, rate: 1 },
      { name: "b", count: 0, rate: 0 },
    ]);
  }, 300000);

  it("retention reads at most 10,000 subjects and caps periods at 30", async () => {
    const t = initConvexTest();
    await t.run(async (ctx) => {
      for (let i = 0; i < 10001; i++) {
        await ctx.db.insert("subjects", {
          scope: "s", subjectRef: `u${i}`, firstSeen: D(1) + i, lastSeen: D(1) + i, eventCount: 1,
        });
      }
    });
    const cohorts = await t.query(api.queries.retention, {
      scope: "s", cohortRange: { from: D(1), to: D(2) }, periods: 50,
    });
    expect(cohorts).toHaveLength(1);
    expect(cohorts[0]!.size).toBe(10000);
    expect(cohorts[0]!.retained).toHaveLength(30);
  }, 300000);
});
