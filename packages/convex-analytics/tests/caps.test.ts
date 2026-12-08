/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { initConvexTest, insertEvents, range } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

// The slowest seeds live in their own files (caps-distribution, caps-backfill, caps-rollups,
// caps-list, caps-funnel, caps-timeseries, caps-uniques) so they run on separate test workers.
describe("documented read caps: funnel and retention", () => {
  it("funnel reads at most 10,000 events per step, oldest first, and flags only more", async () => {
    const t = initConvexTest();
    await insertEvents(
      t,
      { count: 10_000, name: "a", start: D(1) },
      (index) => ({
        subjectRef: `u${index}`,
      }),
    );
    await insertEvents(t, { count: 2, name: "b", start: D(2) }, (index) => ({
      subjectRef: index === 0 ? "u9999" : "u10000",
    }));
    const range = { from: D(1), to: D(3) };
    // At the cap: everything is read and nothing is flagged.
    expect(
      await t.query(api.queries.funnel, {
        range,
        scope: "s",
        steps: ["a", "b"],
      }),
    ).toEqual({
      steps: [
        { count: 10_000, name: "a", rate: 1 },
        { count: 1, name: "b", rate: 1 / 10_000 },
      ],
      truncated: false,
    });
    // One more (newest) step-a event: the read leaves it out, so u10000 never qualifies.
    await insertEvents(
      t,
      { count: 1, name: "a", start: D(1) + 10_000 },
      () => ({
        subjectRef: "u10000",
      }),
    );
    expect(
      await t.query(api.queries.funnel, {
        range,
        scope: "s",
        steps: ["a", "b"],
      }),
    ).toEqual({
      steps: [
        { count: 10_000, name: "a", rate: 1 },
        { count: 1, name: "b", rate: 1 / 10_000 },
      ],
      truncated: true,
    });
  }, 300_000);

  it("retention reads at most 10,000 subjects, flags only more, and caps periods at 30", async () => {
    const t = initConvexTest();
    const insertSubjects = (from: number, to: number) =>
      t.run(async (ctx) => {
        for (const index of range(from, to)) {
          await ctx.db.insert("subjects", {
            eventCount: 1,
            firstSeen: D(1) + index,
            lastSeen: D(1) + index,
            scope: "s",
            subjectRef: `u${index}`,
          });
        }
      });
    const read = () =>
      t.query(api.queries.retention, {
        cohortRange: { from: D(1), to: D(2) },
        periods: 50,
        scope: "s",
      });
    await insertSubjects(0, 10_000);
    const atCap = await read();
    expect(atCap.truncated).toBe(false);
    expect(atCap.cohorts).toHaveLength(1);
    expect(atCap.cohorts[0]?.size).toBe(10_000);
    expect(atCap.cohorts[0]?.retained).toHaveLength(30);
    await insertSubjects(10_000, 10_001);
    const over = await read();
    expect(over.truncated).toBe(true);
    expect(over.cohorts[0]?.size).toBe(10_000);
  }, 300_000);
});
