/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api, internal } from "../src/component/_generated/api.js";

import { FIRST_CURSOR, initConvexTest } from "./test-helpers.js";

type T = ReturnType<typeof initConvexTest>;

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);
const KEY = "secret-key";
const base = { dimensions: [], granularities: [] as [], name: "e", scope: "s" };
const ascii = (n: number) => "x".repeat(n);
const astral = (n: number) => "😀".repeat(n);
const TABLES = [
  "events",
  "rollups",
  "subjects",
  "sessions",
  "scopes",
  "config",
] as const;

async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ data: { code } });
}

/** Every row in every component table, so a rejected write can be shown to change nothing. */
async function snapshot(t: T): Promise<unknown[]> {
  return t.run(async (ctx) =>
    Promise.all(TABLES.map((table) => ctx.db.query(table).collect())),
  );
}

async function rowCount(t: T): Promise<number> {
  const snapshot2 = await snapshot(t);
  return snapshot2.flat().length;
}

/** One write per capped field, built from the value to put in that field. */
const WRITES: [string, (t: T, value: string) => Promise<unknown>][] = [
  [
    "track scope",
    (t, value) => t.mutation(api.mutations.track, { ...base, scope: value }),
  ],
  [
    "track name",
    (t, value) => t.mutation(api.mutations.track, { ...base, name: value }),
  ],
  [
    "track subjectRef",
    (t, value) =>
      t.mutation(api.mutations.track, { ...base, subjectRef: value }),
  ],
  [
    "track sessionRef",
    (t, value) =>
      t.mutation(api.mutations.track, { ...base, sessionRef: value }),
  ],
  [
    "track dedupeKey",
    (t, value) =>
      t.mutation(api.mutations.track, { ...base, dedupeKey: value }),
  ],
  [
    "track dimensions[]",
    (t, value) =>
      t.mutation(api.mutations.track, {
        ...base,
        dimensions: [value],
        props: { [value]: 1 },
      }),
  ],
  [
    "configSet scope",
    (t, value) =>
      t.mutation(api.mutations.configSet, {
        key: "k",
        scope: value,
        value: "v",
      }),
  ],
  [
    "configSet key",
    (t, value) =>
      t.mutation(api.mutations.configSet, {
        key: value,
        scope: "s",
        value: "v",
      }),
  ],
  [
    "configure scope",
    (t, value) =>
      t.mutation(api.mutations.configure, { retentionDays: 1, scope: value }),
  ],
];

describe("512-character cap on write paths", () => {
  it.each(WRITES)(
    "%s accepts exactly 512 characters",
    async (_field, write) => {
      const t = initConvexTest();
      await write(t, ascii(512));
      expect(await rowCount(t)).toBeGreaterThan(0);
    },
  );

  it.each(WRITES)(
    "%s rejects 513 characters and writes nothing",
    async (_field, write) => {
      const t = initConvexTest();
      await expectCode(write(t, ascii(513)), "STRING_TOO_LONG");
      expect(await rowCount(t)).toBe(0);
    },
  );

  it("counts code points: 512 astral characters (1024 UTF-16 units) pass", async () => {
    const t = initConvexTest();
    expect(
      await t.mutation(api.mutations.track, { ...base, name: astral(512) }),
    ).toBe("tracked");
  });

  it("counts code points: 513 astral characters fail", async () => {
    const t = initConvexTest();
    await expectCode(
      t.mutation(api.mutations.track, { ...base, name: astral(513) }),
      "STRING_TOO_LONG",
    );
  });

  it("POST /track with a 513-character name returns 400 with the typed code", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configSet, {
      key: "apiKeys",
      scope: "s",
      value: JSON.stringify([KEY]),
    });
    const response = await t.fetch("/track", {
      body: JSON.stringify({ dimensions: [], name: ascii(513), scope: "s" }),
      headers: { "Content-Type": "application/json", "x-api-key": KEY },
      method: "POST",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      code: "STRING_TOO_LONG",
      error: "name must be at most 512 characters (Unicode code points)",
    });
  });
});

describe("rows stored earlier with values over 512 characters", () => {
  const NAME = "n".repeat(600);
  const NEXT = "m".repeat(600);
  const SUBJECT = "u".repeat(600);
  const SESSION = "r".repeat(600);
  const CONFIG_KEY = "k".repeat(600);
  const range = { from: D(9), to: D(11) };

  /** Rows as an older version without the cap could have stored them. */
  async function legacy(): Promise<T> {
    const t = initConvexTest();
    await t.run(async (ctx) => {
      await ctx.db.insert("scopes", { scope: "s" });
      const event = {
        scope: "s",
        seq: 0,
        sessionRef: SESSION,
        subjectRef: SUBJECT,
      };
      await ctx.db.insert("events", {
        ...event,
        name: NAME,
        props: { n: 5, plan: "pro" },
        ts: D(10),
      });
      await ctx.db.insert("events", {
        ...event,
        name: NEXT,
        props: {},
        ts: D(10) + 1000,
      });
      const day = Date.UTC(2026, 0, 10);
      const rollup = {
        bucket: day,
        count: 1,
        granularity: "day" as const,
        name: NAME,
        scope: "s",
      };
      await ctx.db.insert("rollups", { ...rollup, dim: "", val: "" });
      await ctx.db.insert("rollups", { ...rollup, dim: "plan", val: "pro" });
      await ctx.db.insert("subjects", {
        eventCount: 2,
        firstSeen: D(10),
        lastSeen: D(10),
        scope: "s",
        subjectRef: SUBJECT,
      });
      await ctx.db.insert("sessions", {
        eventCount: 2,
        lastTs: D(10),
        scope: "s",
        sessionRef: SESSION,
        startTs: D(10),
        subjectRef: SUBJECT,
      });
      await ctx.db.insert("config", {
        key: CONFIG_KEY,
        scope: "s",
        value: "v",
      });
    });
    return t;
  }

  it("metric reads them", async () => {
    const t = await legacy();
    const metric = await t.query(api.queries.metric, {
      name: NAME,
      range,
      scope: "s",
    });
    expect(metric.count).toBe(1);
  });

  it("metric with a where filter reads them", async () => {
    const t = await legacy();
    const where = { dim: "plan", val: "pro" };
    const metric = await t.query(api.queries.metric, {
      name: NAME,
      range,
      scope: "s",
      where,
    });
    expect(metric.count).toBe(1);
  });

  it("top reads them", async () => {
    const t = await legacy();
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: NAME,
      range,
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "pro" }]);
  });

  it("timeseries reads them", async () => {
    const t = await legacy();
    const timeseries = await t.query(api.queries.timeseries, {
      granularity: "day",
      name: NAME,
      range,
      scope: "s",
    });
    expect(timeseries.points).toEqual([
      { bucket: Date.UTC(2026, 0, 10), count: 1 },
    ]);
  });

  it("uniques reads them", async () => {
    const t = await legacy();
    const uniques = await t.query(api.queries.uniques, {
      granularity: "day",
      range,
      scope: "s",
    });
    expect(uniques.mau).toBe(1);
  });

  it("funnel reads them", async () => {
    const t = await legacy();
    const { steps } = await t.query(api.queries.funnel, {
      range,
      scope: "s",
      steps: [NAME, NEXT],
    });
    expect(steps.map((s) => [s.name, s.count])).toEqual([
      [NAME, 1],
      [NEXT, 1],
    ]);
  });

  it("retention reads them", async () => {
    const t = await legacy();
    const { cohorts } = await t.query(api.queries.retention, {
      cohortRange: range,
      periods: 1,
      scope: "s",
    });
    expect(cohorts.map((c) => c.size)).toEqual([1]);
  });

  it("distribution reads them", async () => {
    const t = await legacy();
    const histogram = await t.query(api.queries.distribution, {
      buckets: [10],
      measure: "n",
      name: NAME,
      range,
      scope: "s",
    });
    expect(histogram.count).toBe(1);
  });

  it("list reads them", async () => {
    const t = await legacy();
    const page = await t.query(api.queries.list, {
      name: NAME,
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "s",
    });
    expect(page.page.map((e) => [e.subjectRef, e.sessionRef])).toEqual([
      [SUBJECT, SESSION],
    ]);
  });

  it("configGet reads them", async () => {
    const t = await legacy();
    expect(
      await t.query(api.queries.configGet, { key: CONFIG_KEY, scope: "s" }),
    ).toBe("v");
  });

  it("backfill re-derives their rollups", async () => {
    const t = await legacy();
    expect(
      await t.mutation(internal.internal_mutations.backfill, {
        dimensions: ["plan"],
        granularities: ["day"],
        name: NAME,
        scope: "s",
      }),
    ).toEqual({ events: 1, rows: 2 });
  });

  it.each([
    ["name", { name: NAME }],
    ["subjectRef", { subjectRef: SUBJECT }],
    ["sessionRef", { sessionRef: SESSION }],
  ])(
    "track with the stored long %s throws and changes nothing",
    async (_field, override) => {
      const t = await legacy();
      const before = await snapshot(t);
      await expectCode(
        t.mutation(api.mutations.track, { ...base, ...override }),
        "STRING_TOO_LONG",
      );
      expect(await snapshot(t)).toEqual(before);
    },
  );

  it("configSet on the stored long key throws and changes nothing", async () => {
    const t = await legacy();
    const before = await snapshot(t);
    await expectCode(
      t.mutation(api.mutations.configSet, {
        key: CONFIG_KEY,
        scope: "s",
        value: "w",
      }),
      "STRING_TOO_LONG",
    );
    expect(await snapshot(t)).toEqual(before);
  });
});
