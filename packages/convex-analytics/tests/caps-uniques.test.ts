/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { initConvexTest } from "./test-helpers.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TO = Date.UTC(2026, 5, 30, 12);
const FROM = TO - 60 * DAY;

const trendTotal = (r: { trend: { uniques: number }[] }) =>
  r.trend.reduce((sum, p) => sum + p.uniques, 0);

describe("documented read cap: 10,000 subjects for uniques", () => {
  it("reads at most 10,000 subjects, newest first, so wau stays exact when older ones are cut", async () => {
    const t = initConvexTest();
    const insertSubjects = (rows: { lastSeen: number; ref: string }[]) =>
      t.run(async (ctx) => {
        for (const { lastSeen, ref } of rows) {
          await ctx.db.insert("subjects", {
            eventCount: 1,
            firstSeen: lastSeen,
            lastSeen,
            scope: "s",
            subjectRef: ref,
          });
        }
      });
    // 50 subjects inside the 7-day wau window, and 9,950 subjects 10 to 17 days before `to`.
    await insertSubjects(
      Array.from({ length: 50 }, (_, index) => ({
        lastSeen: TO - index * HOUR,
        ref: `w${index}`,
      })),
    );
    for (const chunk of [0, 5000]) {
      await insertSubjects(
        Array.from({ length: Math.min(5000, 9950 - chunk) }, (_, index) => ({
          lastSeen: TO - 10 * DAY - (chunk + index) * MINUTE,
          ref: `m${chunk + index}`,
        })),
      );
    }
    const read = (range: { from?: number; to?: number }) =>
      t.query(api.queries.uniques, { granularity: "day", range, scope: "s" });

    // Under the cap: the last 7 days hold only the 50 wau subjects.
    const week = await read({ from: TO - 7 * DAY, to: TO });
    expect(week).toMatchObject({ mau: 50, truncated: false, wau: 50 });

    // At the cap: every subject is read and nothing is flagged.
    const atCap = await read({ from: FROM, to: TO });
    expect(atCap).toMatchObject({ mau: 10_000, truncated: false, wau: 50 });
    expect(trendTotal(atCap)).toBe(10_000);
    // The read is newest first, but `trend` is returned oldest bucket first.
    const buckets = atCap.trend.map((p) => p.bucket);
    expect(buckets.length).toBeGreaterThan(1);
    expect(buckets).toEqual([...buckets].sort((a, b) => a - b));

    // One more subject, older than all others but inside the mau window: the cut drops it.
    const oldest = TO - 20 * DAY;
    await insertSubjects([{ lastSeen: oldest, ref: "old" }]);
    const over = await read({ from: FROM, to: TO });
    expect(over.truncated).toBe(true);
    // wau is exact: the cut point is older than the wau window.
    expect(over.wau).toBe(50);
    // mau and the trend are lower bounds: the oldest subject's bucket is missing.
    expect(over.mau).toBe(10_000);
    expect(trendTotal(over)).toBe(10_000);
    expect(
      over.trend.some((p) => p.bucket === Math.floor(oldest / DAY) * DAY),
    ).toBe(false);
  }, 300_000);
});
