/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api, internal } from "../src/component/_generated/api.js";

import {
  allPages,
  defined,
  FIRST_CURSOR,
  initConvexTest,
} from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

type T = ReturnType<typeof initConvexTest>;

async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ data: { code } });
}

describe("repeated dimensions and granularities count once", () => {
  it("track counts one event once when dimensions and granularities repeat", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: ["plan", "plan"],
      granularities: ["day", "day", "hour", "hour"],
      name: "e",
      props: { plan: "pro" },
      scope: "s",
      ts: D(1),
    });
    const metric = await t.query(api.queries.metric, {
      name: "e",
      range: {},
      scope: "s",
    });
    expect(metric.count).toBe(1);
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "pro" }]);
    const timeseries = await t.query(api.queries.timeseries, {
      granularity: "hour",
      name: "e",
      range: {},
      scope: "s",
    });
    expect(timeseries.points).toEqual([
      { bucket: Date.UTC(2026, 0, 1, 10), count: 1 },
    ]);
  });

  it("backfill counts each event once when dimensions and granularities repeat", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      props: { plan: "pro" },
      scope: "s",
      ts: D(1),
    });
    const result = await t.mutation(internal.internal_mutations.backfill, {
      dimensions: ["plan", "plan"],
      granularities: ["day", "day"],
      name: "e",
      scope: "s",
    });
    expect(result).toEqual({ events: 1, rows: 2 });
    const metric = await t.query(api.queries.metric, {
      name: "e",
      range: {},
      scope: "s",
    });
    expect(metric.count).toBe(1);
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "pro" }]);
  });
});

describe("backfill keeps rollups apart when a dimension or value contains |", () => {
  it("rebuilds the same rows track wrote", async () => {
    const t = initConvexTest();
    const dimensions = ["a", "a|b"];
    for (const props of [{ a: "b|c" }, { "a|b": "c" }] as Record<
      string,
      string
    >[]) {
      await t.mutation(api.mutations.track, {
        dimensions,
        granularities: ["day"],
        name: "e",
        props,
        scope: "s",
        ts: D(1),
      });
    }
    const read = async () => {
      const top = await t.query(api.queries.top, {
        dimension: "a",
        name: "e",
        scope: "s",
      });
      const top2 = await t.query(api.queries.top, {
        dimension: "a|b",
        name: "e",
        scope: "s",
      });
      return {
        a: top.rows,
        ab: top2.rows,
      };
    };
    const before = await read();
    expect(before).toEqual({
      a: [{ count: 1, value: "b|c" }],
      ab: [{ count: 1, value: "c" }],
    });
    expect(
      await t.mutation(internal.internal_mutations.backfill, {
        dimensions,
        granularities: ["day"],
        name: "e",
        scope: "s",
      }),
    ).toEqual({ events: 2, rows: 3 });
    expect(await read()).toEqual(before);
  });
});

const track = (
  t: T,
  { name, subjectRef, ts }: { name: string; subjectRef: string; ts: number },
) =>
  t.mutation(api.mutations.track, {
    dimensions: [],
    granularities: ["day"],
    name,
    scope: "s",
    subjectRef,
    ts,
  });

describe("funnel with a repeated step name", () => {
  const range = { from: D(1) - 1000, to: D(2) };

  it("needs a second, later event for the second step", async () => {
    const t = initConvexTest();
    await track(t, { name: "view", subjectRef: "once", ts: D(1) });
    await track(t, { name: "view", subjectRef: "twice", ts: D(1) });
    await track(t, { name: "view", subjectRef: "twice", ts: D(1) + 1 });
    const { steps } = await t.query(api.queries.funnel, {
      range,
      scope: "s",
      steps: ["view", "view"],
    });
    expect(steps).toEqual([
      { count: 2, name: "view", rate: 1 },
      { count: 1, name: "view", rate: 0.5 },
    ]);
  });

  it("does not reuse an earlier step's event after another step at the same time", async () => {
    const t = initConvexTest();
    await track(t, { name: "view", subjectRef: "u1", ts: D(1) });
    await track(t, { name: "click", subjectRef: "u1", ts: D(1) });
    await track(t, { name: "view", subjectRef: "u2", ts: D(1) });
    await track(t, { name: "click", subjectRef: "u2", ts: D(1) });
    await track(t, { name: "view", subjectRef: "u2", ts: D(1) + 5 });
    const { steps } = await t.query(api.queries.funnel, {
      range,
      scope: "s",
      steps: ["view", "click", "view"],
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
  ])(
    "configSet rejects %s=%j with INVALID_CONFIG and stores nothing",
    async (key, value) => {
      const t = initConvexTest();
      await expectCode(
        t.mutation(api.mutations.configSet, { key, scope: "s", value }),
        "INVALID_CONFIG",
      );
      expect(
        await t.query(api.queries.configGet, { key, scope: "s" }),
      ).toBeNull();
    },
  );

  it("configSet stores valid values for configure-owned keys and any value for other keys", async () => {
    const t = initConvexTest();
    for (const [key, value] of [
      ["retentionDays", "30"],
      ["sessionIdleMs", "1000"],
      ["sampleRate", "0"],
      ["other", "0"],
    ] as const) {
      await t.mutation(api.mutations.configSet, { key, scope: "s", value });
      expect(await t.query(api.queries.configGet, { key, scope: "s" })).toBe(
        value,
      );
    }
  });

  it.each(["0", "-1", "nope"])(
    "prune ignores a stored retentionDays=%j and keeps a fresh event",
    async (value) => {
      const t = initConvexTest();
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "s",
        ts: Date.now() - 1000,
      });
      // A row an earlier version let configSet write, inserted directly.
      await t.run(async (ctx) => {
        await ctx.db.insert("config", {
          key: "retentionDays",
          scope: "s",
          value,
        });
      });
      expect(
        await t.mutation(internal.internal_mutations.prune, { scope: "s" }),
      ).toEqual({ deleted: 0 });
      const page = await t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
        scope: "s",
      });
      expect(page.page).toHaveLength(1);
    },
  );

  it("closeSessions ignores a stored sessionIdleMs=0 and keeps an active session open", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      sessionRef: "x",
      ts: Date.now() - 1000,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("config", {
        key: "sessionIdleMs",
        scope: "s",
        value: "0",
      });
    });
    expect(
      await t.mutation(internal.internal_mutations.closeSessions, {
        scope: "s",
      }),
    ).toEqual({ closed: 0 });
  });
});

describe("reads and backfill reject empty strings", () => {
  const q = api.queries;
  const cases: [string, (t: T) => Promise<unknown>][] = [
    ["metric scope", (t) => t.query(q.metric, { name: "e", scope: "" })],
    ["metric name", (t) => t.query(q.metric, { name: "", scope: "s" })],
    [
      "metric where.dim",
      (t) =>
        t.query(q.metric, {
          name: "e",
          scope: "s",
          where: { dim: "", val: "" },
        }),
    ],
    [
      "top scope",
      (t) => t.query(q.top, { dimension: "d", name: "e", scope: "" }),
    ],
    [
      "top name",
      (t) => t.query(q.top, { dimension: "d", name: "", scope: "s" }),
    ],
    [
      "top dimension",
      (t) => t.query(q.top, { dimension: "", name: "e", scope: "s" }),
    ],
    [
      "timeseries scope",
      (t) =>
        t.query(q.timeseries, {
          granularity: "day",
          name: "e",
          range: {},
          scope: "",
        }),
    ],
    [
      "timeseries name",
      (t) =>
        t.query(q.timeseries, {
          granularity: "day",
          name: "",
          range: {},
          scope: "s",
        }),
    ],
    [
      "timeseries where.dim",
      (t) =>
        t.query(q.timeseries, {
          granularity: "day",
          name: "e",
          range: {},
          scope: "s",
          where: { dim: "", val: 1 },
        }),
    ],
    [
      "uniques scope",
      (t) => t.query(q.uniques, { granularity: "day", range: {}, scope: "" }),
    ],
    [
      "funnel scope",
      (t) => t.query(q.funnel, { range: {}, scope: "", steps: ["a", "b"] }),
    ],
    [
      "funnel step",
      (t) => t.query(q.funnel, { range: {}, scope: "s", steps: ["a", ""] }),
    ],
    [
      "retention scope",
      (t) => t.query(q.retention, { cohortRange: {}, periods: 3, scope: "" }),
    ],
    [
      "distribution scope",
      (t) =>
        t.query(q.distribution, {
          buckets: [1],
          measure: "m",
          name: "e",
          scope: "",
        }),
    ],
    [
      "distribution name",
      (t) =>
        t.query(q.distribution, {
          buckets: [1],
          measure: "m",
          name: "",
          scope: "s",
        }),
    ],
    [
      "distribution measure",
      (t) =>
        t.query(q.distribution, {
          buckets: [1],
          measure: "",
          name: "e",
          scope: "s",
        }),
    ],
    [
      "distribution where.dim",
      (t) =>
        t.query(q.distribution, {
          buckets: [1],
          measure: "m",
          name: "e",
          scope: "s",
          where: { dim: "", val: "x" },
        }),
    ],
    [
      "list scope",
      (t) =>
        t.query(q.list, {
          name: "e",
          paginationOpts: { cursor: FIRST_CURSOR, numItems: 1 },
          scope: "",
        }),
    ],
    [
      "list name",
      (t) =>
        t.query(q.list, {
          name: "",
          paginationOpts: { cursor: FIRST_CURSOR, numItems: 1 },
          scope: "s",
        }),
    ],
    [
      "backfill scope",
      (t) =>
        t.mutation(internal.internal_mutations.backfill, {
          dimensions: [],
          granularities: [],
          name: "e",
          scope: "",
        }),
    ],
    [
      "backfill name",
      (t) =>
        t.mutation(internal.internal_mutations.backfill, {
          dimensions: [],
          granularities: [],
          name: "",
          scope: "s",
        }),
    ],
    [
      "backfill dimensions entry",
      (t) =>
        t.mutation(internal.internal_mutations.backfill, {
          dimensions: ["plan", ""],
          granularities: [],
          name: "e",
          scope: "s",
        }),
    ],
  ];

  it.each(cases)(
    "%s rejects an empty string with EMPTY_STRING",
    async (_label, call) => {
      await expectCode(call(initConvexTest()), "EMPTY_STRING");
    },
  );

  it("a rejected backfill keeps the existing dimension rollups", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: ["plan"],
      granularities: ["day"],
      name: "e",
      props: { plan: "pro" },
      scope: "s",
      ts: D(1),
    });
    await expectCode(
      t.mutation(internal.internal_mutations.backfill, {
        dimensions: [""],
        granularities: ["day"],
        name: "e",
        scope: "s",
      }),
      "EMPTY_STRING",
    );
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "pro" }]);
  });
});

async function seedTies(t: T): Promise<void> {
  for (const n of [1, 2, 3, 4]) {
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      props: { n },
      scope: "s",
      ts: D(2),
    });
  }
  await t.mutation(api.mutations.track, {
    dimensions: [],
    granularities: ["day"],
    name: "e",
    props: { n: 0 },
    scope: "s",
    ts: D(1),
  });
}

describe("list pages through events that share a ts", () => {
  it("returns every event exactly once, newest first, across page edges inside a ts", async () => {
    const t = initConvexTest();
    await seedTies(t);
    const results = await allPages(async (cursor) =>
      t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor, numItems: 2 },
        scope: "s",
      }),
    );
    const seen = results.flatMap((result) =>
      result.page.map((e) => e.props.n as number),
    );
    const pages = results.map((result) => result.page.length);
    // Same ts: newest insert first (index order is ts, then _creationTime, descending).
    expect(seen).toEqual([4, 3, 2, 1, 0]);
    expect(pages).toEqual([2, 2, 1]);
  });

  it("fills a whole page from events at the cursor's ts when enough remain there", async () => {
    const t = initConvexTest();
    for (const n of [1, 2, 3, 4, 5]) {
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        props: { n },
        scope: "s",
        ts: D(2),
      });
    }
    const list = (cursor: null | string) =>
      t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor, numItems: 2 },
        scope: "s",
      });
    const first = await list(FIRST_CURSOR);
    const second = await list(first.continueCursor);
    expect(second.page.map((e) => e.props.n)).toEqual([3, 2]);
    expect(second.isDone).toBe(false);
    const third = await list(second.continueCursor);
    expect(third.page.map((e) => e.props.n)).toEqual([1]);
    expect(third.isDone).toBe(true);
  });

  it("round-trips a negative fractional ts and a fractional _creationTime in the cursor", async () => {
    const t = initConvexTest();
    for (const n of [1, 2, 3]) {
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        props: { n },
        scope: "s",
        ts: -1.5,
      });
    }
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      props: { n: 0 },
      scope: "s",
      ts: -2.25,
    });
    const list = (cursor: null | string, numberItems = 1) =>
      t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor, numItems: numberItems },
        scope: "s",
      });

    const results = await allPages(async (cursor) => list(cursor));
    const seen = results.flatMap((result) =>
      result.page.map((e) => e.props.n as number),
    );
    results.slice(0, -1).forEach((result) => {
      expect(result.continueCursor.startsWith("-1.5:")).toBe(true);
    });
    expect(seen).toEqual([3, 2, 1, 0]);

    // A real backend gives `_creationTime` a fractional part. A fractional cursor between the
    // two newest events must resume after the newest (n=3); a rejected, truncated or ignored
    // cursor fails.
    const all = await list(FIRST_CURSOR, 10);
    const between = defined(all.page[1])._creationTime + 0.0005;
    expect(Number.isInteger(between)).toBe(false);
    expect(between).toBeLessThan(defined(all.page[0])._creationTime);
    const result2 = await list(`${defined(all.page[0]).ts}:${between}`, 10);
    expect(result2.page.map((e) => e.props.n)).toEqual([2, 1, 0]);
  });

  it("still accepts an older ts-only cursor and resumes strictly before that ts", async () => {
    const t = initConvexTest();
    await seedTies(t);
    const result = await t.query(api.queries.list, {
      name: "e",
      paginationOpts: { cursor: String(D(2)), numItems: 10 },
      scope: "s",
    });
    expect(result.page.map((e) => e.props.n)).toEqual([0]);
    expect(result.isDone).toBe(true);
  });

  it.each(["", "   ", "abc", "1:", ":1", "1:2:3", " 1", "NaN"])(
    "rejects the cursor %j with INVALID_CURSOR",
    async (cursor) => {
      const t = initConvexTest();
      await seedTies(t);
      await expectCode(
        t.query(api.queries.list, {
          name: "e",
          paginationOpts: { cursor, numItems: 2 },
          scope: "s",
        }),
        "INVALID_CURSOR",
      );
    },
  );
});
