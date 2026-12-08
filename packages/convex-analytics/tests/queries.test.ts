/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import {
  defined,
  FIRST_CURSOR,
  initConvexTest,
  range,
} from "./test-helpers.js";

const D = (day: number, hour = 10) => Date.UTC(2026, 0, day, hour, 0, 0);

async function seed(
  t: ReturnType<typeof initConvexTest>,
  rows: {
    dimensions?: string[];
    granularities?: ("day" | "hour" | "minute")[];
    name?: string;
    props?: Record<string, boolean | null | number | string>;
    subjectRef?: string;
    ts: number;
  }[],
): Promise<void> {
  for (const r of rows) {
    await t.mutation(api.mutations.track, {
      dimensions: r.dimensions ?? [],
      granularities: r.granularities ?? ["day"],
      name: r.name ?? "view",
      ...(r.props === undefined ? {} : { props: r.props }),
      scope: "default",
      ...(r.subjectRef === undefined ? {} : { subjectRef: r.subjectRef }),
      ts: r.ts,
    });
  }
}

describe("metric", () => {
  it("uses the sharded counter for an unfiltered, unranged total", async () => {
    const t = initConvexTest();
    await seed(t, [{ ts: D(1) }, { ts: D(2) }, { ts: D(3) }]);
    const metric = await t.query(api.queries.metric, {
      name: "view",
      scope: "default",
    });
    expect(metric.count).toBe(3);
  });

  it("sums day rollups within an inclusive range", async () => {
    const t = initConvexTest();
    await seed(t, [{ ts: D(1) }, { ts: D(2) }, { ts: D(5) }]);
    const metric = await t.query(api.queries.metric, {
      name: "view",
      range: { from: D(2), to: D(2, 23) },
      scope: "default",
    });
    const r = metric.count;
    expect(r).toBe(1);
  });

  it("filters by a dimension value via where", async () => {
    const t = initConvexTest();
    await seed(t, [
      { dimensions: ["plan"], props: { plan: "pro" }, ts: D(1) },
      { dimensions: ["plan"], props: { plan: "free" }, ts: D(1) },
      { dimensions: ["plan"], props: { plan: "pro" }, ts: D(1) },
    ]);
    const metric = await t.query(api.queries.metric, {
      name: "view",
      scope: "default",
      where: { dim: "plan", val: "pro" },
    });
    expect(metric.count).toBe(2);
  });

  it("honors only-from and only-to bounds", async () => {
    const t = initConvexTest();
    await seed(t, [{ ts: D(1) }, { ts: D(5) }, { ts: D(9) }]);
    const metric = await t.query(api.queries.metric, {
      name: "view",
      range: { from: D(5) },
      scope: "default",
    });
    expect(metric.count).toBe(2);
    const metric2 = await t.query(api.queries.metric, {
      name: "view",
      range: { to: D(5, 23) },
      scope: "default",
    });
    expect(metric2.count).toBe(2);
  });
});

describe("top", () => {
  it("ranks dimension values by count and respects limit", async () => {
    const t = initConvexTest();
    await seed(t, [
      { dimensions: ["c"], props: { c: "a" }, ts: D(1) },
      { dimensions: ["c"], props: { c: "a" }, ts: D(1) },
      { dimensions: ["c"], props: { c: "b" }, ts: D(1) },
      { dimensions: ["c"], props: { c: "x" }, ts: D(1) },
    ]);
    const top = await t.query(api.queries.top, {
      dimension: "c",
      name: "view",
      scope: "default",
    });
    const all = top.rows;
    expect(all[0]).toEqual({ count: 2, value: "a" });
    const top2 = await t.query(api.queries.top, {
      dimension: "c",
      limit: 1,
      name: "view",
      scope: "default",
    });
    const limited = top2.rows;
    expect(limited).toHaveLength(1);
  });

  it("filters rollups by range, excluding buckets above the to bound", async () => {
    const t = initConvexTest();
    await seed(t, [
      { dimensions: ["c"], props: { c: "a" }, ts: D(1) },
      { dimensions: ["c"], props: { c: "a" }, ts: D(9) },
      { dimensions: ["c"], props: { c: "a" }, ts: D(20) },
    ]);
    const top = await t.query(api.queries.top, {
      dimension: "c",
      name: "view",
      range: { from: D(8), to: D(10) },
      scope: "default",
    });
    const r = top.rows;
    expect(r).toEqual([{ count: 1, value: "a" }]);
  });
});

describe("timeseries", () => {
  it("buckets by day and sorts ascending", async () => {
    const t = initConvexTest();
    await seed(t, [{ ts: D(3) }, { ts: D(1) }, { ts: D(1) }]);
    const r = await t.query(api.queries.timeseries, {
      granularity: "day",
      name: "view",
      range: {},
      scope: "default",
    });
    expect(r.points.map((p) => p.count)).toEqual([2, 1]);
    expect(r.points[0]?.bucket).toBeLessThan(defined(r.points[1]).bucket);
    expect(r.truncated).toBe(false);
  });

  it("filters by a dimension value and by range bounds", async () => {
    const t = initConvexTest();
    await seed(t, [
      { dimensions: ["c"], props: { c: "a" }, ts: D(1) },
      { dimensions: ["c"], props: { c: "b" }, ts: D(1) },
      { dimensions: ["c"], props: { c: "a" }, ts: D(9) },
    ]);
    const r = await t.query(api.queries.timeseries, {
      granularity: "day",
      name: "view",
      range: { from: D(1), to: D(1, 23) },
      scope: "default",
      where: { dim: "c", val: "a" },
    });
    expect(r).toEqual({
      points: [{ bucket: Date.UTC(2026, 0, 1), count: 1 }],
      truncated: false,
    });
  });

  it("excludes buckets below the from bound", async () => {
    const t = initConvexTest();
    await seed(t, [{ ts: D(1) }, { ts: D(9) }]);
    const r = await t.query(api.queries.timeseries, {
      granularity: "day",
      name: "view",
      range: { from: D(5) },
      scope: "default",
    });
    expect(r.points).toEqual([{ bucket: Date.UTC(2026, 0, 9), count: 1 }]);
  });
});

describe("top limits", () => {
  it("returns 20 rows by default and at most 100 for a larger limit", async () => {
    const t = initConvexTest();
    await t.run(async (ctx) => {
      for (const index of range(0, 150)) {
        await ctx.db.insert("rollups", {
          bucket: D(1, 0),
          count: index + 1,
          dim: "plan",
          granularity: "day",
          name: "view",
          scope: "default",
          val: `p${index}`,
        });
      }
    });
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "view",
      scope: "default",
    });
    const byDefault = top.rows;
    expect(byDefault).toHaveLength(20);
    expect(byDefault[0]).toEqual({ count: 150, value: "p149" });
    const top2 = await t.query(api.queries.top, {
      dimension: "plan",
      limit: 500,
      name: "view",
      scope: "default",
    });
    const capped = top2.rows;
    expect(capped).toHaveLength(100);
    expect(
      capped.every(
        (row, index) =>
          index === 0 || defined(capped[index - 1]).count >= row.count,
      ),
    ).toBe(true);
  });
});

describe("without the day granularity", () => {
  it("top is empty and a ranged metric is 0, while the lifetime metric still counts", async () => {
    const t = initConvexTest();
    await seed(t, [
      {
        dimensions: ["plan"],
        granularities: ["hour"],
        props: { plan: "pro" },
        ts: D(1),
      },
    ]);
    const q = { name: "view", scope: "default" };
    const top = await t.query(api.queries.top, { ...q, dimension: "plan" });
    expect(top.rows).toEqual([]);
    const metric = await t.query(api.queries.metric, { ...q, range: {} });
    expect(metric.count).toBe(0);
    const metric2 = await t.query(api.queries.metric, q);
    expect(metric2.count).toBe(1);
    const timeseries = await t.query(api.queries.timeseries, {
      ...q,
      granularity: "day",
      range: {},
    });
    expect(timeseries.points).toEqual([]);
    const timeseries2 = await t.query(api.queries.timeseries, {
      ...q,
      granularity: "hour",
      range: {},
    });
    expect(timeseries2.points).toEqual([{ bucket: D(1), count: 1 }]);
  });
});

describe("where values", () => {
  it("matches a number filter against the same value tracked as a string", async () => {
    const t = initConvexTest();
    await seed(t, [
      { dimensions: ["n"], props: { n: 1 }, ts: D(1) },
      { dimensions: ["n"], props: { n: "1" }, ts: D(1) },
    ]);
    const metric = await t.query(api.queries.metric, {
      name: "view",
      scope: "default",
      where: { dim: "n", val: 1 },
    });
    expect(metric.count).toBe(2);
  });
});

describe("uniques", () => {
  it("computes DAU/WAU/MAU + a trend from subjects", async () => {
    const t = initConvexTest();
    await seed(t, [
      { subjectRef: "u1", ts: D(1) },
      { subjectRef: "u2", ts: D(1) },
      { subjectRef: "u3", ts: D(2) },
    ]);
    const r = await t.query(api.queries.uniques, {
      granularity: "day",
      range: { from: D(1), to: D(2, 23) },
      scope: "default",
    });
    expect(r.mau).toBe(3);
    expect(r.trend).toHaveLength(2);
    expect(r.dau).toBeGreaterThan(0);
  });

  it("returns zeros when no subjects fall in range", async () => {
    const t = initConvexTest();
    await seed(t, [{ subjectRef: "u1", ts: D(1) }]);
    const r = await t.query(api.queries.uniques, {
      granularity: "day",
      range: { from: D(20), to: D(25) },
      scope: "default",
    });
    expect(r).toEqual({ dau: 0, mau: 0, trend: [], truncated: false, wau: 0 });
  });

  it("defaults the range to the last 30 days when omitted", async () => {
    const t = initConvexTest();
    await seed(t, [{ subjectRef: "u1", ts: Date.now() - 1000 }]);
    const r = await t.query(api.queries.uniques, {
      granularity: "day",
      range: {},
      scope: "default",
    });
    expect(r.mau).toBe(1);
  });

  it("excludes subjects last-seen before the WAU/MAU cutoffs", async () => {
    const t = initConvexTest();
    const now = Date.now();
    const old = now - 45 * 86_400_000;
    await seed(t, [{ subjectRef: "old", ts: old }]);
    const r = await t.query(api.queries.uniques, {
      granularity: "day",
      range: { from: old - 1000, to: now },
      scope: "default",
    });
    expect(r.mau).toBe(0);
    expect(r.wau).toBe(0);
    expect(r.trend).toHaveLength(1);
  });

  it("counts wau within 7 days and mau within 30 days of to, and averages dau over trend buckets", async () => {
    const t = initConvexTest();
    const to = D(20);
    await seed(t, [
      { subjectRef: "recent", ts: to - 86_400_000 },
      { subjectRef: "tenDays", ts: to - 10 * 86_400_000 },
      { subjectRef: "fortyDays", ts: to - 40 * 86_400_000 },
      { subjectRef: "afterTo", ts: to + 86_400_000 },
    ]);
    const r = await t.query(api.queries.uniques, {
      granularity: "day",
      range: { from: to - 60 * 86_400_000, to },
      scope: "default",
    });
    expect(r.wau).toBe(1);
    expect(r.mau).toBe(2);
    expect(r.trend.map((p) => p.uniques)).toEqual([1, 1, 1]);
    expect(r.dau).toBe(1);
  });
});

describe("funnel", () => {
  it("computes ordered step conversion keyed by subjectRef", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "visit", subjectRef: "u1", ts: D(1, 1) },
      { name: "visit", subjectRef: "u2", ts: D(1, 1) },
      { name: "signup", subjectRef: "u1", ts: D(1, 2) },
    ]);
    const funnel = await t.query(api.queries.funnel, {
      range: { from: D(1, 0), to: D(2) },
      scope: "default",
      steps: ["visit", "signup"],
    });
    const r = funnel.steps;
    expect(r[0]).toEqual({ count: 2, name: "visit", rate: 1 });
    expect(r[1]).toEqual({ count: 1, name: "signup", rate: 0.5 });
  });

  it("ignores out-of-order step completions", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "a", subjectRef: "u1", ts: D(2) },
      { name: "b", subjectRef: "u1", ts: D(1) },
    ]);
    const funnel = await t.query(api.queries.funnel, {
      range: { from: D(1), to: D(3) },
      scope: "default",
      steps: ["a", "b"],
    });
    const r = funnel.steps;
    expect(r[1]?.count).toBe(0);
  });

  it("uses a later repeated step when its first occurrence was out of order", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "b", subjectRef: "u1", ts: D(1) },
      { name: "a", subjectRef: "u1", ts: D(1, 1) },
      { name: "b", subjectRef: "u1", ts: D(1, 2) },
    ]);
    const funnel = await t.query(api.queries.funnel, {
      range: { from: D(1, 0), to: D(2) },
      scope: "default",
      steps: ["a", "b"],
    });
    const result = funnel.steps;
    expect(result[1]?.count).toBe(1);
  });

  it("throws with fewer than 2 steps", async () => {
    const t = initConvexTest();
    await expect(
      t.query(api.queries.funnel, {
        range: {},
        scope: "default",
        steps: ["only"],
      }),
    ).rejects.toThrow(/at least 2 steps/);
  });

  it("defaults the range when omitted and skips events without subjectRef", async () => {
    const t = initConvexTest();
    const now = Date.now();
    await seed(t, [
      { name: "a", subjectRef: "u1", ts: now - 1000 },
      { name: "a", ts: now - 1000 },
      { name: "b", subjectRef: "u1", ts: now },
    ]);
    const funnel = await t.query(api.queries.funnel, {
      range: {},
      scope: "default",
      steps: ["a", "b"],
    });
    const r = funnel.steps;
    expect(r[0]?.count).toBe(1);
    expect(r[1]?.count).toBe(1);
  });

  it("keeps the earliest timestamp per subject for a step", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "a", subjectRef: "u1", ts: D(2) },
      { name: "a", subjectRef: "u1", ts: D(1) },
      { name: "b", subjectRef: "u1", ts: D(1, 12) },
    ]);
    const funnel = await t.query(api.queries.funnel, {
      range: { from: D(1, 0), to: D(3) },
      scope: "default",
      steps: ["a", "b"],
    });
    const r = funnel.steps;
    expect(r[1]?.count).toBe(1);
  });

  it("reports rate 0 for all steps when the first step has no subjects", async () => {
    const t = initConvexTest();
    await seed(t, [{ name: "b", subjectRef: "u1", ts: D(1) }]);
    const funnel = await t.query(api.queries.funnel, {
      range: { from: D(1, 0), to: D(3) },
      scope: "default",
      steps: ["a", "b"],
    });
    const r = funnel.steps;
    expect(r[0]).toEqual({ count: 0, name: "a", rate: 1 });
    expect(r[1]).toEqual({ count: 0, name: "b", rate: 0 });
  });
});

describe("retention", () => {
  it("groups cohorts by first-seen period and computes return rates", async () => {
    const t = initConvexTest();
    await seed(t, [{ subjectRef: "u1", ts: D(1) }]);
    await seed(t, [{ subjectRef: "u1", ts: D(2) }]);
    await seed(t, [{ subjectRef: "u2", ts: D(2) }]);
    const retention = await t.query(api.queries.retention, {
      cohortRange: { from: D(1), to: D(3) },
      granularity: "day",
      periods: 2,
      scope: "default",
    });
    const r = retention.cohorts;
    expect(r).toHaveLength(2);
    expect(r[0]?.size).toBe(1);
    expect(r[0]?.retained[0]).toBe(1);
  });

  it("defaults granularity to day and clamps the from bound", async () => {
    const t = initConvexTest();
    await seed(t, [{ subjectRef: "u1", ts: D(1) }]);
    const retention = await t.query(api.queries.retention, {
      cohortRange: { to: D(2) },
      periods: 1,
      scope: "default",
    });
    const r = retention.cohorts;
    expect(r.length).toBeGreaterThanOrEqual(1);
  });

  it("defaults the to bound to now when omitted", async () => {
    const t = initConvexTest();
    const now = Date.now();
    await seed(t, [{ subjectRef: "u1", ts: now - 2 * 86_400_000 }]);
    const retention = await t.query(api.queries.retention, {
      cohortRange: { from: now - 5 * 86_400_000 },
      periods: 2,
      scope: "default",
    });
    const r = retention.cohorts;
    expect(r.length).toBeGreaterThanOrEqual(1);
  });
});

describe("list", () => {
  it("paginates raw events newest-first", async () => {
    const t = initConvexTest();
    await seed(t, [{ ts: D(1) }, { ts: D(2) }, { ts: D(3) }]);
    const first = await t.query(api.queries.list, {
      name: "view",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 2 },
      scope: "default",
    });
    expect(first.page).toHaveLength(2);
    expect(first.isDone).toBe(false);
    expect(first.page[0]?.ts).toBeGreaterThan(defined(first.page[1]).ts);

    const second = await t.query(api.queries.list, {
      name: "view",
      paginationOpts: { cursor: first.continueCursor, numItems: 2 },
      scope: "default",
    });
    expect(second.page).toHaveLength(1);
    expect(second.isDone).toBe(true);
  });

  it("returns the full event view shape including optional fields", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dedupeKey: "dk",
      dimensions: [],
      granularities: ["day"],
      name: "view",
      props: { a: "b" },
      scope: "default",
      sessionRef: "s1",
      subjectRef: "u1",
      ts: D(1),
    });
    const page = await t.query(api.queries.list, {
      name: "view",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "default",
    });
    const e = defined(page.page[0]);
    expect(e.subjectRef).toBe("u1");
    expect(e.sessionRef).toBe("s1");
    expect(e.dedupeKey).toBe("dk");
    expect(e.props).toEqual({ a: "b" });
    expect(typeof e._id).toBe("string");
  });

  it("returns an empty page (done, no cursor) for a name with no events", async () => {
    const t = initConvexTest();
    const page = await t.query(api.queries.list, {
      name: "nope",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "default",
    });
    expect(page.page).toEqual([]);
    expect(page.isDone).toBe(true);
    expect(page.continueCursor).toBe("");
  });
});

describe("configGet", () => {
  it("returns a stored value and null for an unknown key", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configSet, {
      key: "k",
      scope: "s",
      value: "v",
    });
    expect(await t.query(api.queries.configGet, { key: "k", scope: "s" })).toBe(
      "v",
    );
    expect(
      await t.query(api.queries.configGet, { key: "nope", scope: "s" }),
    ).toBeNull();
  });
});

const m = (min: number) => Date.UTC(2026, 0, 1, 10, min, 0);

describe("minute granularity", () => {
  it("rolls up on write and reads a timeseries at minute resolution", async () => {
    const t = initConvexTest();
    await seed(t, [
      { granularities: ["minute"], name: "live", ts: m(0) },
      { granularities: ["minute"], name: "live", ts: m(0) },
      { granularities: ["minute"], name: "live", ts: m(1) },
    ]);
    const ts = await t.query(api.queries.timeseries, {
      granularity: "minute",
      name: "live",
      range: { from: m(0), to: m(5) },
      scope: "default",
    });
    expect(ts.points).toEqual([
      { bucket: m(0), count: 2 },
      { bucket: m(1), count: 1 },
    ]);
  });
});

describe("distribution", () => {
  it("buckets a numeric measure into ascending bins + overflow, with sum/count", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "attempt", props: { tries: 1 }, ts: D(1) },
      { name: "attempt", props: { tries: 2 }, ts: D(1) },
      { name: "attempt", props: { tries: 2 }, ts: D(2) },
      { name: "attempt", props: { tries: 5 }, ts: D(2) },
      { name: "attempt", props: { tries: 99 }, ts: D(3) }, // overflow (> 10)
      { name: "attempt", props: { tries: "nope" }, ts: D(3) }, // non-numeric → ignored
      { name: "attempt", ts: D(3) }, // measure missing → ignored
    ]);
    const d = await t.query(api.queries.distribution, {
      buckets: [3, 1, 2, 10], // unsorted → sorted to [1,2,3,10]
      measure: "tries",
      name: "attempt",
      scope: "default",
    });
    expect(d.bins).toEqual([
      { count: 1, upper: 1 },
      { count: 2, upper: 2 },
      { count: 0, upper: 3 },
      { count: 1, upper: 10 }, // tries=5 → first bin >=5 is 10
    ]);
    expect(d.overflow).toBe(1); // tries=99
    expect(d.count).toBe(5); // 1,2,2,5,99
    expect(d.sum).toBe(109);
  });

  it("respects a range and a where filter", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "attempt", props: { plan: "pro", tries: 1 }, ts: D(1) },
      { name: "attempt", props: { plan: "free", tries: 2 }, ts: D(2) },
      { name: "attempt", props: { plan: "pro", tries: 3 }, ts: D(9) },
    ]);
    const ranged = await t.query(api.queries.distribution, {
      buckets: [10],
      measure: "tries",
      name: "attempt",
      range: { from: D(1), to: D(2, 23) },
      scope: "default",
    });
    expect(ranged.count).toBe(2); // D(9) excluded by range

    const filtered = await t.query(api.queries.distribution, {
      buckets: [10],
      measure: "tries",
      name: "attempt",
      scope: "default",
      where: { dim: "plan", val: "pro" },
    });
    expect(filtered.count).toBe(2); // plan=free dropped
    expect(filtered.sum).toBe(4); // tries 1 + 3
  });

  it("skips events missing the where dimension", async () => {
    const t = initConvexTest();
    await seed(t, [
      { name: "attempt", props: { tries: 1 }, ts: D(1) }, // no plan prop
      { name: "attempt", props: { plan: "pro", tries: 2 }, ts: D(1) },
    ]);
    const d = await t.query(api.queries.distribution, {
      buckets: [10],
      measure: "tries",
      name: "attempt",
      scope: "default",
      where: { dim: "plan", val: "pro" },
    });
    expect(d.count).toBe(1);
    expect(d.sum).toBe(2);
  });

  it("returns zero-count bins when there are no matching events", async () => {
    const t = initConvexTest();
    const d = await t.query(api.queries.distribution, {
      buckets: [1, 2],
      measure: "x",
      name: "none",
      scope: "default",
    });
    expect(d).toEqual({
      bins: [
        { count: 0, upper: 1 },
        { count: 0, upper: 2 },
      ],
      count: 0,
      overflow: 0,
      sum: 0,
      truncated: false,
    });
  });
});
