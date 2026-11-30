/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import type { FunctionReturnType } from "convex/server";
import { api, internal } from "../src/component/_generated/api.js";
import { initConvexTest } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

type T = ReturnType<typeof initConvexTest>;

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ data: { code } });
}

describe("repeated dimensions and granularities count once", () => {
  it("track counts one event once when dimensions and granularities repeat", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { plan: "pro" }, ts: D(1),
      dimensions: ["plan", "plan"], granularities: ["day", "day", "hour", "hour"],
    });
    expect((await t.query(api.queries.metric, { scope: "s", name: "e", range: {} })).count).toBe(1);
    expect((await t.query(api.queries.top, { scope: "s", name: "e", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 1 }]);
    expect(
      (await t.query(api.queries.timeseries, {
        scope: "s", name: "e", granularity: "hour", range: {},
      })).points,
    ).toEqual([{ bucket: Date.UTC(2026, 0, 1, 10), count: 1 }]);
  });

  it("backfill counts each event once when dimensions and granularities repeat", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { plan: "pro" }, ts: D(1),
      dimensions: [], granularities: ["day"],
    });
    const res = await t.mutation(internal.internal_mutations.backfill, {
      scope: "s", name: "e", dimensions: ["plan", "plan"], granularities: ["day", "day"],
    });
    expect(res).toEqual({ events: 1, rows: 2 });
    expect((await t.query(api.queries.metric, { scope: "s", name: "e", range: {} })).count).toBe(1);
    expect((await t.query(api.queries.top, { scope: "s", name: "e", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 1 }]);
  });
});

describe("backfill keeps rollups apart when a dimension or value contains |", () => {
  it("rebuilds the same rows track wrote", async () => {
    const t = initConvexTest();
    const dimensions = ["a", "a|b"];
    for (const props of [{ a: "b|c" }, { "a|b": "c" }] as Array<Record<string, string>>) {
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", props, ts: D(1), dimensions, granularities: ["day"],
      });
    }
    const read = async () => ({
      a: (await t.query(api.queries.top, { scope: "s", name: "e", dimension: "a" })).rows,
      ab: (await t.query(api.queries.top, { scope: "s", name: "e", dimension: "a|b" })).rows,
    });
    const before = await read();
    expect(before).toEqual({ a: [{ value: "b|c", count: 1 }], ab: [{ value: "c", count: 1 }] });
    expect(
      await t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "e", dimensions, granularities: ["day"],
      }),
    ).toEqual({ events: 2, rows: 3 });
    expect(await read()).toEqual(before);
  });
});

describe("funnel with a repeated step name", () => {
  const range = { from: D(1) - 1000, to: D(2) };
  const track = (t: T, name: string, subjectRef: string, ts: number) =>
    t.mutation(api.mutations.track, {
      scope: "s", name, subjectRef, ts, dimensions: [], granularities: ["day"],
    });

  it("needs a second, later event for the second step", async () => {
    const t = initConvexTest();
    await track(t, "view", "once", D(1));
    await track(t, "view", "twice", D(1));
    await track(t, "view", "twice", D(1) + 1);
    const { steps } = await t.query(api.queries.funnel, { scope: "s", steps: ["view", "view"], range });
    expect(steps).toEqual([
      { name: "view", count: 2, rate: 1 },
      { name: "view", count: 1, rate: 0.5 },
    ]);
  });

  it("does not reuse an earlier step's event after another step at the same time", async () => {
    const t = initConvexTest();
    await track(t, "view", "u1", D(1));
    await track(t, "click", "u1", D(1));
    await track(t, "view", "u2", D(1));
    await track(t, "click", "u2", D(1));
    await track(t, "view", "u2", D(1) + 5);
    const { steps } = await t.query(api.queries.funnel, {
      scope: "s", steps: ["view", "click", "view"], range,
    });
    expect(steps.map((s) => s.count)).toEqual([2, 2, 1]);
  });
});

describe("configSet cannot store a value configure rejects", () => {
  it.each([
    ["retentionDays", "0"],
    ["retentionDays", "-1"],
    ["retentionDays", "abc"],
    ["retentionDays", ""],
    ["retentionDays", "Infinity"],
    ["sessionIdleMs", "0"],
    ["sessionIdleMs", "-5"],
    ["sessionIdleMs", "  "],
    ["sampleRate", "1.5"],
    ["sampleRate", "-0.1"],
    ["sampleRate", "x"],
    ["sampleRate", ""],
  ])("configSet rejects %s=%j with INVALID_CONFIG and stores nothing", async (key, value) => {
    const t = initConvexTest();
    await expectCode(
      t.mutation(api.mutations.configSet, { scope: "s", key, value }),
      "INVALID_CONFIG",
    );
    expect(await t.query(api.queries.configGet, { scope: "s", key })).toBeNull();
  });

  it("configSet stores valid values for configure-owned keys and any value for other keys", async () => {
    const t = initConvexTest();
    for (const [key, value] of [
      ["retentionDays", "30"],
      ["sessionIdleMs", "1000"],
      ["sampleRate", "0"],
      ["other", "0"],
    ] as const) {
      await t.mutation(api.mutations.configSet, { scope: "s", key, value });
      expect(await t.query(api.queries.configGet, { scope: "s", key })).toBe(value);
    }
  });

  it.each(["0", "-1", "nope"])(
    "prune ignores a stored retentionDays=%j and keeps a fresh event",
    async (value) => {
      const t = initConvexTest();
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", ts: Date.now() - 1000, dimensions: [], granularities: ["day"],
      });
      // A row an earlier version let configSet write, inserted directly.
      await t.run(async (ctx) => {
        await ctx.db.insert("config", { scope: "s", key: "retentionDays", value });
      });
      expect(await t.mutation(internal.internal_mutations.prune, { scope: "s" }))
        .toEqual({ deleted: 0 });
      const page = await t.query(api.queries.list, {
        scope: "s", name: "e", paginationOpts: { numItems: 10, cursor: null },
      });
      expect(page.page).toHaveLength(1);
    },
  );

  it("closeSessions ignores a stored sessionIdleMs=0 and keeps an active session open", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", sessionRef: "x", ts: Date.now() - 1000,
      dimensions: [], granularities: ["day"],
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("config", { scope: "s", key: "sessionIdleMs", value: "0" });
    });
    expect(await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" }))
      .toEqual({ closed: 0 });
  });
});

describe("reads and backfill reject empty strings", () => {
  const q = api.queries;
  const cases: Array<[string, (t: T) => Promise<unknown>]> = [
    ["metric scope", (t) => t.query(q.metric, { scope: "", name: "e" })],
    ["metric name", (t) => t.query(q.metric, { scope: "s", name: "" })],
    ["metric where.dim", (t) =>
      t.query(q.metric, { scope: "s", name: "e", where: { dim: "", val: "" } })],
    ["top scope", (t) => t.query(q.top, { scope: "", name: "e", dimension: "d" })],
    ["top name", (t) => t.query(q.top, { scope: "s", name: "", dimension: "d" })],
    ["top dimension", (t) => t.query(q.top, { scope: "s", name: "e", dimension: "" })],
    ["timeseries scope", (t) =>
      t.query(q.timeseries, { scope: "", name: "e", granularity: "day", range: {} })],
    ["timeseries name", (t) =>
      t.query(q.timeseries, { scope: "s", name: "", granularity: "day", range: {} })],
    ["timeseries where.dim", (t) =>
      t.query(q.timeseries, {
        scope: "s", name: "e", granularity: "day", range: {}, where: { dim: "", val: 1 },
      })],
    ["uniques scope", (t) => t.query(q.uniques, { scope: "", granularity: "day", range: {} })],
    ["funnel scope", (t) => t.query(q.funnel, { scope: "", steps: ["a", "b"], range: {} })],
    ["funnel step", (t) => t.query(q.funnel, { scope: "s", steps: ["a", ""], range: {} })],
    ["retention scope", (t) => t.query(q.retention, { scope: "", cohortRange: {}, periods: 3 })],
    ["distribution scope", (t) =>
      t.query(q.distribution, { scope: "", name: "e", measure: "m", buckets: [1] })],
    ["distribution name", (t) =>
      t.query(q.distribution, { scope: "s", name: "", measure: "m", buckets: [1] })],
    ["distribution measure", (t) =>
      t.query(q.distribution, { scope: "s", name: "e", measure: "", buckets: [1] })],
    ["distribution where.dim", (t) =>
      t.query(q.distribution, {
        scope: "s", name: "e", measure: "m", buckets: [1], where: { dim: "", val: "x" },
      })],
    ["list scope", (t) =>
      t.query(q.list, { scope: "", name: "e", paginationOpts: { numItems: 1, cursor: null } })],
    ["list name", (t) =>
      t.query(q.list, { scope: "s", name: "", paginationOpts: { numItems: 1, cursor: null } })],
    ["backfill scope", (t) =>
      t.mutation(internal.internal_mutations.backfill, {
        scope: "", name: "e", dimensions: [], granularities: [],
      })],
    ["backfill name", (t) =>
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "", dimensions: [], granularities: [],
      })],
    ["backfill dimensions entry", (t) =>
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "e", dimensions: ["plan", ""], granularities: [],
      })],
  ];

  it.each(cases)("%s rejects an empty string with EMPTY_STRING", async (_label, call) => {
    await expectCode(call(initConvexTest()), "EMPTY_STRING");
  });

  it("a rejected backfill keeps the existing dimension rollups", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { plan: "pro" }, ts: D(1),
      dimensions: ["plan"], granularities: ["day"],
    });
    await expectCode(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "e", dimensions: [""], granularities: ["day"],
      }),
      "EMPTY_STRING",
    );
    expect((await t.query(api.queries.top, { scope: "s", name: "e", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 1 }]);
  });
});

describe("list pages through events that share a ts", () => {
  async function seedTies(t: T): Promise<void> {
    for (const n of [1, 2, 3, 4]) {
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", props: { n }, ts: D(2), dimensions: [], granularities: ["day"],
      });
    }
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { n: 0 }, ts: D(1), dimensions: [], granularities: ["day"],
    });
  }

  it("returns every event exactly once, newest first, across page edges inside a ts", async () => {
    const t = initConvexTest();
    await seedTies(t);
    const seen: number[] = [];
    const pages: number[] = [];
    let cursor: string | null = null;
    for (;;) {
      const res: FunctionReturnType<typeof api.queries.list> = await t.query(api.queries.list, {
        scope: "s", name: "e", paginationOpts: { numItems: 2, cursor },
      });
      pages.push(res.page.length);
      seen.push(...res.page.map((e) => e.props["n"] as number));
      if (res.isDone) break;
      cursor = res.continueCursor;
    }
    // Same ts: newest insert first (index order is ts, then _creationTime, descending).
    expect(seen).toEqual([4, 3, 2, 1, 0]);
    expect(pages).toEqual([2, 2, 1]);
  });

  it("fills a whole page from events at the cursor's ts when enough remain there", async () => {
    const t = initConvexTest();
    for (const n of [1, 2, 3, 4, 5]) {
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", props: { n }, ts: D(2), dimensions: [], granularities: ["day"],
      });
    }
    const list = (cursor: string | null) =>
      t.query(api.queries.list, { scope: "s", name: "e", paginationOpts: { numItems: 2, cursor } });
    const first = await list(null);
    const second = await list(first.continueCursor);
    expect(second.page.map((e) => e.props["n"])).toEqual([3, 2]);
    expect(second.isDone).toBe(false);
    const third = await list(second.continueCursor);
    expect(third.page.map((e) => e.props["n"])).toEqual([1]);
    expect(third.isDone).toBe(true);
  });

  it("round-trips a negative fractional ts and a fractional _creationTime in the cursor", async () => {
    const t = initConvexTest();
    for (const n of [1, 2, 3]) {
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", props: { n }, ts: -1.5, dimensions: [], granularities: ["day"],
      });
    }
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { n: 0 }, ts: -2.25, dimensions: [], granularities: ["day"],
    });
    const list = (cursor: string | null, numItems = 1) =>
      t.query(api.queries.list, { scope: "s", name: "e", paginationOpts: { numItems, cursor } });

    const seen: number[] = [];
    let cursor: string | null = null;
    for (;;) {
      const res: FunctionReturnType<typeof api.queries.list> = await list(cursor);
      seen.push(...res.page.map((e) => e.props["n"] as number));
      if (res.isDone) break;
      expect(res.continueCursor.startsWith("-1.5:")).toBe(true);
      cursor = res.continueCursor;
    }
    expect(seen).toEqual([3, 2, 1, 0]);

    // A real backend gives `_creationTime` a fractional part. A fractional cursor between the
    // two newest events must resume after the newest (n=3); a rejected, truncated or ignored
    // cursor fails.
    const all = await list(null, 10);
    const between = all.page[1]!._creationTime + 0.0005;
    expect(Number.isInteger(between)).toBe(false);
    expect(between).toBeLessThan(all.page[0]!._creationTime);
    const res = await list(`${all.page[0]!.ts}:${between}`, 10);
    expect(res.page.map((e) => e.props["n"])).toEqual([2, 1, 0]);
  });

  it("still accepts an older ts-only cursor and resumes strictly before that ts", async () => {
    const t = initConvexTest();
    await seedTies(t);
    const res = await t.query(api.queries.list, {
      scope: "s", name: "e", paginationOpts: { numItems: 10, cursor: String(D(2)) },
    });
    expect(res.page.map((e) => e.props["n"])).toEqual([0]);
    expect(res.isDone).toBe(true);
  });

  it.each(["", "   ", "abc", "1:", ":1", "1:2:3", " 1", "NaN"])(
    "rejects the cursor %j with INVALID_CURSOR",
    async (cursor) => {
      const t = initConvexTest();
      await seedTies(t);
      await expectCode(
        t.query(api.queries.list, {
          scope: "s", name: "e", paginationOpts: { numItems: 2, cursor },
        }),
        "INVALID_CURSOR",
      );
    },
  );
});
