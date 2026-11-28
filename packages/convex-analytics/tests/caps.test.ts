/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

// The slowest seeds live in their own files (caps-distribution, caps-backfill, caps-rollups,
// caps-list, caps-funnel, caps-timeseries, caps-uniques) so they run on separate test workers.
describe("documented read caps: funnel and retention", () => {
  it("funnel reads at most 10,000 events per step, oldest first, and flags only more", async () => {
    const t = initConvexTest();
    await insertEvents(t, "a", 10000, D(1), (i) => ({ subjectRef: `u${i}` }));
    await insertEvents(t, "b", 2, D(2), (i) => ({ subjectRef: i === 0 ? "u9999" : "u10000" }));
    const range = { from: D(1), to: D(3) };
    // Exactly at the cap: everything is read and nothing is flagged.
    expect(await t.query(api.queries.funnel, { scope: "s", steps: ["a", "b"], range })).toEqual({
      steps: [
        { name: "a", count: 10000, rate: 1 },
        { name: "b", count: 1, rate: 1 / 10000 },
      ],
      truncated: false,
    });
    // One more (newest) step-a event: it is left out, so u10000 never qualifies.
    await insertEvents(t, "a", 1, D(1) + 10000, () => ({ subjectRef: "u10000" }));
    expect(await t.query(api.queries.funnel, { scope: "s", steps: ["a", "b"], range })).toEqual({
      steps: [
        { name: "a", count: 10000, rate: 1 },
        { name: "b", count: 1, rate: 1 / 10000 },
      ],
      truncated: true,
    });
  }, 300000);

  it("retention reads at most 10,000 subjects, flags only more, and caps periods at 30", async () => {
    const t = initConvexTest();
    const insertSubjects = (from: number, to: number) =>
      t.run(async (ctx) => {
        for (let i = from; i < to; i++) {
          await ctx.db.insert("subjects", {
            scope: "s", subjectRef: `u${i}`, firstSeen: D(1) + i, lastSeen: D(1) + i, eventCount: 1,
          });
        }
      });
    const read = () =>
      t.query(api.queries.retention, {
        scope: "s", cohortRange: { from: D(1), to: D(2) }, periods: 50,
      });
    await insertSubjects(0, 10000);
    const atCap = await read();
    expect(atCap.truncated).toBe(false);
    expect(atCap.cohorts).toHaveLength(1);
    expect(atCap.cohorts[0]!.size).toBe(10000);
    expect(atCap.cohorts[0]!.retained).toHaveLength(30);
    await insertSubjects(10000, 10001);
    const over = await read();
    expect(over.truncated).toBe(true);
    expect(over.cohorts[0]!.size).toBe(10000);
  }, 300000);
});
