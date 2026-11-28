/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api, internal } from "../src/component/_generated/api.js";
import { initConvexTest } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

type T = ReturnType<typeof initConvexTest>;

/** Insert `count` raw events directly (no rollups), oldest first, one ms apart from `start`. */
async function insertEvents(
  t: T,
  name: string,
  count: number,
  start: number,
  row: (i: number) => { subjectRef?: string; props?: Record<string, number> } = () => ({}),
): Promise<void> {
  const CHUNK = 5000;
  for (let from = 0; from < count; from += CHUNK) {
    await t.run(async (ctx) => {
      for (let i = from; i < Math.min(from + CHUNK, count); i++) {
        await ctx.db.insert("events", {
          scope: "s", name, props: {}, ts: start + i, seq: 0, ...row(i),
        });
      }
    });
  }
}

describe("documented read and backfill caps", () => {
  it("backfill above 50,000 retained events throws the documented error and keeps rollups", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "big", props: { plan: "pro" }, ts: D(1),
      dimensions: ["plan"], granularities: ["day"],
    });
    await insertEvents(t, "big", 50000, D(2));
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: ["plan"], granularities: ["day"],
      }),
    ).rejects.toThrow(
      "backfill requires at most 50000 retained events; existing rollups were preserved",
    );
    expect(await t.query(api.queries.top, { scope: "s", name: "big", dimension: "plan" }))
      .toEqual([{ value: "pro", count: 1 }]);
    expect(await t.query(api.queries.metric, { scope: "s", name: "big", range: {} })).toBe(1);
  }, 300000);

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
