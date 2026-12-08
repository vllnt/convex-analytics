/// <reference types="vite/client" />
import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";
import { withInputErrors } from "../src/component/http.js";

import { FIRST_CURSOR, initConvexTest } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);
const KEY = "secret-key";
const auth = { "x-api-key": KEY } as Record<string, string>;
const base = { dimensions: [], granularities: [] as [], name: "e", scope: "s" };

type T = ReturnType<typeof initConvexTest>;

async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ data: { code } });
}

async function seeded(): Promise<T> {
  const t = initConvexTest();
  await t.mutation(api.mutations.configSet, {
    key: "apiKeys",
    scope: "s",
    value: JSON.stringify([KEY]),
  });
  return t;
}

describe("track input validation", () => {
  it.each([Number.NaN, Infinity, -Infinity])(
    "rejects ts=%s and stores nothing",
    async (ts) => {
      const t = initConvexTest();
      await expectCode(
        t.mutation(api.mutations.track, { ...base, ts }),
        "INVALID_TIMESTAMP",
      );
      const metric = await t.query(api.queries.metric, {
        name: "e",
        scope: "s",
      });
      expect(metric.count).toBe(0);
      expect(
        await t.query(api.queries.timeseries, {
          granularity: "day",
          name: "e",
          range: {},
          scope: "s",
        }),
      ).toEqual({ points: [], truncated: false });
    },
  );

  it.each([
    ["scope", { scope: "" }],
    ["name", { name: "" }],
    ["subjectRef", { subjectRef: "" }],
    ["sessionRef", { sessionRef: "" }],
    ["dedupeKey", { dedupeKey: "" }],
    ["dimensions", { dimensions: [""] }],
  ])("rejects an empty %s", async (_field, override) => {
    const t = initConvexTest();
    await expectCode(
      t.mutation(api.mutations.track, { ...base, ...override }),
      "EMPTY_STRING",
    );
  });

  it.each([Number.NaN, -0.1, 1.1, Infinity])(
    "rejects sampleRate=%s",
    async (sampleRate) => {
      const t = initConvexTest();
      await expectCode(
        t.mutation(api.mutations.track, { ...base, sampleRate }),
        "INVALID_SAMPLE_RATE",
      );
    },
  );

  it.each([Number.NaN, Infinity])(
    "rejects a non-finite number prop (%s)",
    async (n) => {
      const t = initConvexTest();
      await expectCode(
        t.mutation(api.mutations.track, { ...base, props: { size: n } }),
        "INVALID_PROP_VALUE",
      );
    },
  );

  it("does not roll up dimensions inherited from Object.prototype", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      ...base,
      dimensions: ["constructor", "plan"],
      granularities: ["day"],
      props: { plan: "pro" },
    });
    const top = await t.query(api.queries.top, {
      dimension: "constructor",
      name: "e",
      scope: "s",
    });
    expect(top.rows).toEqual([]);
    const top2 = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top2.rows).toEqual([{ count: 1, value: "pro" }]);
  });
});

describe("config input validation", () => {
  it("rejects empty scope and key in configSet and empty scope in configure", async () => {
    const t = initConvexTest();
    await expectCode(
      t.mutation(api.mutations.configSet, { key: "k", scope: "", value: "v" }),
      "EMPTY_STRING",
    );
    await expectCode(
      t.mutation(api.mutations.configSet, { key: "", scope: "s", value: "v" }),
      "EMPTY_STRING",
    );
    await expectCode(
      t.mutation(api.mutations.configure, { scope: "" }),
      "EMPTY_STRING",
    );
  });

  it.each([
    { retentionDays: -1 },
    { retentionDays: 0 },
    { retentionDays: Number.NaN },
    { sessionIdleMs: -5 },
    { sessionIdleMs: Infinity },
  ])("rejects configure(%o)", async (options) => {
    const t = initConvexTest();
    await expectCode(
      t.mutation(api.mutations.configure, { scope: "s", ...options }),
      "INVALID_CONFIG",
    );
  });

  it("rejects an out-of-range sampleRate in configure", async () => {
    const t = initConvexTest();
    await expectCode(
      t.mutation(api.mutations.configure, { sampleRate: 2, scope: "s" }),
      "INVALID_SAMPLE_RATE",
    );
  });
});

describe("query input validation", () => {
  const nan = { from: Number.NaN };
  const inf = { to: Infinity };

  it("rejects non-finite range bounds on every ranged query", async () => {
    const t = initConvexTest();
    const q = api.queries;
    await expectCode(
      t.query(q.metric, { name: "e", range: nan, scope: "s" }),
      "INVALID_TIMESTAMP",
    );
    await expectCode(
      t.query(q.top, { dimension: "d", name: "e", range: inf, scope: "s" }),
      "INVALID_TIMESTAMP",
    );
    await expectCode(
      t.query(q.timeseries, {
        granularity: "day",
        name: "e",
        range: nan,
        scope: "s",
      }),
      "INVALID_TIMESTAMP",
    );
    await expectCode(
      t.query(q.uniques, { granularity: "day", range: inf, scope: "s" }),
      "INVALID_TIMESTAMP",
    );
    await expectCode(
      t.query(q.funnel, { range: nan, scope: "s", steps: ["a", "b"] }),
      "INVALID_TIMESTAMP",
    );
    await expectCode(
      t.query(q.retention, { cohortRange: nan, periods: 3, scope: "s" }),
      "INVALID_TIMESTAMP",
    );
    await expectCode(
      t.query(q.distribution, {
        buckets: [1],
        measure: "m",
        name: "e",
        range: inf,
        scope: "s",
      }),
      "INVALID_TIMESTAMP",
    );
  });

  it.each([0, -1, 2.5, Number.NaN])(
    "top rejects limit=%s (negative limit used to slice from the end)",
    async (limit) => {
      const t = initConvexTest();
      await expectCode(
        t.query(api.queries.top, {
          dimension: "d",
          limit,
          name: "e",
          scope: "s",
        }),
        "INVALID_COUNT",
      );
    },
  );

  it("top with a valid limit returns exactly that many rows", async () => {
    const t = initConvexTest();
    for (const plan of ["a", "b", "c"]) {
      await t.mutation(api.mutations.track, {
        ...base,
        dimensions: ["plan"],
        granularities: ["day"],
        props: { plan },
        ts: D(1),
      });
    }
    const { rows } = await t.query(api.queries.top, {
      dimension: "plan",
      limit: 2,
      name: "e",
      scope: "s",
    });
    expect(rows).toHaveLength(2);
  });

  it.each([0, -3, 1.5, Number.NaN])(
    "retention rejects periods=%s",
    async (periods) => {
      const t = initConvexTest();
      await expectCode(
        t.query(api.queries.retention, {
          cohortRange: {},
          periods,
          scope: "s",
        }),
        "INVALID_COUNT",
      );
    },
  );

  it("distribution rejects non-finite bucket bounds", async () => {
    const t = initConvexTest();
    await expectCode(
      t.query(api.queries.distribution, {
        buckets: [1, Number.NaN],
        measure: "m",
        name: "e",
        scope: "s",
      }),
      "INVALID_BUCKETS",
    );
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "list rejects numItems=%s",
    async (numberItems) => {
      const t = initConvexTest();
      await expectCode(
        t.query(api.queries.list, {
          name: "e",
          paginationOpts: { cursor: FIRST_CURSOR, numItems: numberItems },
          scope: "s",
        }),
        "INVALID_COUNT",
      );
    },
  );

  it("list rejects a cursor that is not a timestamp", async () => {
    const t = initConvexTest();
    await expectCode(
      t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor: "garbage", numItems: 5 },
        scope: "s",
      }),
      "INVALID_CURSOR",
    );
  });
});

describe("range reads only load the requested buckets", () => {
  it("metric / top / timeseries / uniques honour inclusive day bounds", async () => {
    const t = initConvexTest();
    for (const day of [1, 2, 3]) {
      await t.mutation(api.mutations.track, {
        ...base,
        dimensions: ["plan"],
        granularities: ["day"],
        props: { plan: `p${day}` },
        subjectRef: `u${day}`,
        ts: D(day),
      });
    }
    const range = { from: D(2), to: D(2) };
    const metric = await t.query(api.queries.metric, {
      name: "e",
      range,
      scope: "s",
    });
    expect(metric.count).toBe(1);
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      range,
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "p2" }]);
    const points = await t.query(api.queries.timeseries, {
      granularity: "day",
      name: "e",
      range: { to: D(2) },
      scope: "s",
    });
    expect(points.points.map((p) => p.count)).toEqual([1, 1]);
    const uniques = await t.query(api.queries.uniques, {
      granularity: "day",
      range: { from: D(2), to: D(3) },
      scope: "s",
    });
    expect(uniques.trend.map((p) => p.uniques)).toEqual([1, 1]);
  });
});

const post = (t: T, body: unknown) =>
  t.fetch("/track", {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { ...auth, "Content-Type": "application/json" },
    method: "POST",
  });

describe("HTTP input handling", () => {
  it.each(["null", "[]", "42", '"x"'])(
    "400s on a non-object body (%s)",
    async (raw) => {
      const t = await seeded();
      // scope defaults to "default", which has no keys here; configure it too.
      await t.mutation(api.mutations.configSet, {
        key: "apiKeys",
        scope: "default",
        value: JSON.stringify([KEY]),
      });
      const post2 = await post(t, raw);
      expect(post2.status).toBe(400);
    },
  );

  it("400s on bad dimensions, props and granularities instead of failing the action", async () => {
    const t = await seeded();
    const ok = { dimensions: [], name: "e", scope: "s" };
    const post2 = await post(t, { ...ok, dimensions: [1] });
    expect(post2.status).toBe(400);
    const post3 = await post(t, { ...ok, props: "x" });
    expect(post3.status).toBe(400);
    const post4 = await post(t, { ...ok, props: [1] });
    expect(post4.status).toBe(400);
    const post5 = await post(t, { ...ok, granularities: ["week"] });
    expect(post5.status).toBe(400);
    const post6 = await post(t, { ...ok, granularities: "day" });
    expect(post6.status).toBe(400);
  });

  it("400s with the typed code for ts=1e999 (parses to Infinity) and stores nothing", async () => {
    const t = await seeded();
    const response = await post(
      t,
      '{"scope":"s","name":"e","dimensions":[],"ts":1e999}',
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      code: "INVALID_TIMESTAMP",
      error: "ts must be a finite number",
    });
    const metric = await t.query(api.queries.metric, { name: "e", scope: "s" });
    expect(metric.count).toBe(0);
  });

  it("keeps the 400 body keys in main's order: error, then code", async () => {
    const t = await seeded();
    const response = await post(
      t,
      '{"scope":"s","name":"e","dimensions":[],"ts":1e999}',
    );
    expect(Object.keys((await response.json()) as object)).toEqual([
      "error",
      "code",
    ]);
  });

  it("400s on a prop key Convex cannot store instead of failing the action", async () => {
    const t = await seeded();
    for (const key of ["$bad", "é", "a\nb", "x".repeat(1025)]) {
      const response = await post(t, {
        dimensions: [],
        name: "e",
        props: { [key]: 1 },
        scope: "s",
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.code).toBe("INVALID_PROP_KEY");
    }
  });

  it("400s on a non-finite prop value and on empty-string refs", async () => {
    const t = await seeded();
    const ok = { dimensions: [], name: "e", scope: "s" };
    const post2 = await post(
      t,
      '{"scope":"s","name":"e","dimensions":[],"props":{"n":1e999}}',
    );
    expect(post2.status).toBe(400);
    const post3 = await post(t, { ...ok, subjectRef: "" });
    expect(post3.status).toBe(400);
  });

  it("400s on malformed numeric query params instead of silently widening the range", async () => {
    const t = await seeded();
    const get = (path: string) => t.fetch(`${path}&scope=s`, { headers: auth });
    const get2 = await get("/metric?name=e&from=abc");
    expect(get2.status).toBe(400);
    const get3 = await get("/metric?name=e&to=");
    expect(get3.status).toBe(400);
    const get4 = await get("/top?name=e&dimension=d&limit=abc");
    expect(get4.status).toBe(400);
    const get5 = await get("/top?name=e&dimension=d&limit=-1");
    expect(get5.status).toBe(400);
    const get6 = await get("/timeseries?name=e&from=1e999");
    expect(get6.status).toBe(400);
    const get7 = await get("/uniques?from=NaN");
    expect(get7.status).toBe(400);
  });

  it("400s on nested or array prop values", async () => {
    const t = await seeded();
    for (const bad of [{ a: 1 }, [1]]) {
      const response = await post(t, {
        dimensions: [],
        name: "e",
        props: { n: bad },
        scope: "s",
      });
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.code).toBe("INVALID_PROP_VALUE");
    }
  });

  it("reports a stored API key list that is not valid JSON as misconfigured", async () => {
    const t = await seeded();
    await t.mutation(api.mutations.configSet, {
      key: "apiKeys",
      scope: "s",
      value: "{",
    });
    const response = await t.fetch("/metric?name=e&scope=s", { headers: auth });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "API keys misconfigured" });
  });

  it("treats a non-array or non-string apiKeys value as misconfigured", async () => {
    const t = await seeded();
    for (const value of ['"just-a-string"', "[1,2]"]) {
      await t.mutation(api.mutations.configSet, {
        key: "apiKeys",
        scope: "s",
        value,
      });
      const response = await t.fetch("/metric?name=e&scope=s", {
        headers: auth,
      });
      expect(response.status).toBe(500);
    }
  });
});

describe("withInputErrors", () => {
  it("maps a typed input error to 400 and rethrows everything else", async () => {
    const typed = await withInputErrors(() =>
      Promise.reject(
        new ConvexError({ code: "INVALID_COUNT", message: "limit bad" }),
      ),
    );
    expect(typed.status).toBe(400);
    expect(await typed.json()).toEqual({
      code: "INVALID_COUNT",
      error: "limit bad",
    });

    const untyped = new ConvexError("plain string data");
    await expect(withInputErrors(() => Promise.reject(untyped))).rejects.toBe(
      untyped,
    );
    const unknown = new Error("boom");
    await expect(withInputErrors(() => Promise.reject(unknown))).rejects.toBe(
      unknown,
    );
  });
});
