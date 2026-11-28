/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest } from "./test-helpers.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TO = Date.UTC(2026, 5, 30, 12);
const FROM = TO - 60 * DAY;

describe("documented read cap: 10,000 subjects for uniques", () => {
  it("reads at most 10,000 subjects, newest first, so wau stays exact when older ones are cut", async () => {
    const t = initConvexTest();
    const insertSubjects = (rows: Array<{ ref: string; lastSeen: number }>) =>
      t.run(async (ctx) => {
        for (const { ref, lastSeen } of rows) {
          await ctx.db.insert("subjects", {
            scope: "s", subjectRef: ref, firstSeen: lastSeen, lastSeen, eventCount: 1,
          });
        }
      });
    // 50 subjects inside the 7-day wau window, and 9,950 subjects 10 to 17 days before `to`.
    await insertSubjects(Array.from({ length: 50 }, (_, i) => ({ ref: `w${i}`, lastSeen: TO - i * HOUR })));
    for (let chunk = 0; chunk < 9950; chunk += 5000) {
      await insertSubjects(
        Array.from({ length: Math.min(5000, 9950 - chunk) }, (_, j) => ({
          ref: `m${chunk + j}`,
          lastSeen: TO - 10 * DAY - (chunk + j) * MINUTE,
        })),
      );
    }
    const read = (range: { from?: number; to?: number }) =>
      t.query(api.queries.uniques, { scope: "s", granularity: "day", range });

    // Under the cap: the last 7 days hold only the 50 wau subjects.
    const week = await read({ from: TO - 7 * DAY, to: TO });
    expect(week).toMatchObject({ wau: 50, mau: 50, truncated: false });

    // Exactly at the cap: every subject is read and nothing is flagged.
    const atCap = await read({ from: FROM, to: TO });
    expect(atCap).toMatchObject({ wau: 50, mau: 10000, truncated: false });
    const trendTotal = (r: { trend: Array<{ uniques: number }> }) =>
      r.trend.reduce((sum, p) => sum + p.uniques, 0);
    expect(trendTotal(atCap)).toBe(10000);
    // The read is newest first, but `trend` is returned oldest bucket first.
    const buckets = atCap.trend.map((p) => p.bucket);
    expect(buckets.length).toBeGreaterThan(1);
    expect(buckets).toEqual([...buckets].sort((a, b) => a - b));

    // One more subject, older than all others but inside the mau window: the cut drops it.
    const oldest = TO - 20 * DAY;
    await insertSubjects([{ ref: "old", lastSeen: oldest }]);
    const over = await read({ from: FROM, to: TO });
    expect(over.truncated).toBe(true);
    // wau is exact: the cut point is older than the wau window.
    expect(over.wau).toBe(50);
    // mau and the trend are lower bounds: the oldest subject's bucket is missing.
    expect(over.mau).toBe(10000);
    expect(trendTotal(over)).toBe(10000);
    expect(over.trend.some((p) => p.bucket === Math.floor(oldest / DAY) * DAY)).toBe(false);
  }, 300000);
});
