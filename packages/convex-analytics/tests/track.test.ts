/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, internal } from "../src/component/_generated/api.js";

import {
  FIRST_CURSOR,
  initConvexTest,
  inSequence,
  range,
} from "./test-helpers.js";

const DAY = Date.UTC(2026, 0, 15, 10, 0, 0);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("track — rollup-on-write", () => {
  it("inserts raw event, bumps total counter, rolls up declared dims (hour+day)", async () => {
    const t = initConvexTest();
    const result = await t.mutation(api.mutations.track, {
      dimensions: ["plan", "source"],
      granularities: ["hour", "day"],
      name: "signup",
      props: { plan: "pro", source: "ad" },
      scope: "default",
      subjectRef: "u1",
      ts: DAY,
    });
    expect(result).toBe("tracked");

    const metric = await t.query(api.queries.metric, {
      name: "signup",
      scope: "default",
    });
    expect(metric.count).toBe(1);
    const metric2 = await t.query(api.queries.metric, {
      name: "signup",
      scope: "default",
      where: { dim: "plan", val: "pro" },
    });
    expect(metric2.count).toBe(1);
    const top = await t.query(api.queries.top, {
      dimension: "source",
      name: "signup",
      scope: "default",
    });
    expect(top.rows).toEqual([{ count: 1, value: "ad" }]);

    const hourly = await t.query(api.queries.timeseries, {
      granularity: "hour",
      name: "signup",
      range: {},
      scope: "default",
    });
    expect(hourly.points).toHaveLength(1);
    expect(hourly.points[0]?.count).toBe(1);
  });

  it("defaults ts to now, props to {}, granularities to [day] when empty", async () => {
    const t = initConvexTest();
    const before = Date.now();
    const r = await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: [],
      name: "ping",
      scope: "s",
    });
    expect(r).toBe("tracked");
    const page = await t.query(api.queries.list, {
      name: "ping",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "s",
    });
    expect(page.page).toHaveLength(1);
    expect(page.page[0]?.props).toEqual({});
    expect(page.page[0]?.ts).toBeGreaterThanOrEqual(before);
  });

  it("upserts a subject (firstSeen/lastSeen/eventCount) across two events", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "default",
      subjectRef: "u1",
      ts: DAY,
    });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "default",
      subjectRef: "u1",
      ts: DAY - 1000,
    });
    const subjects = await t.run(async (ctx) =>
      ctx.db
        .query("subjects")
        .withIndex("by_scope_subject", (q) =>
          q.eq("scope", "default").eq("subjectRef", "u1"),
        )
        .unique(),
    );
    expect(subjects?.eventCount).toBe(2);
    expect(subjects?.firstSeen).toBe(DAY - 1000);
    expect(subjects?.lastSeen).toBe(DAY);
  });

  it("upserts a session and derives seq from the session event count", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "default",
      sessionRef: "sess1",
      subjectRef: "u1",
      ts: DAY,
    });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "default",
      sessionRef: "sess1",
      ts: DAY + 1000,
    });
    const page = await t.query(api.queries.list, {
      name: "e",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "default",
    });
    const seqs = page.page.map((e) => e.seq).sort();
    expect(seqs).toEqual([0, 1]);

    const session = await t.run(async (ctx) =>
      ctx.db
        .query("sessions")
        .withIndex("by_scope_session", (q) =>
          q.eq("scope", "default").eq("sessionRef", "sess1"),
        )
        .unique(),
    );
    expect(session?.eventCount).toBe(2);
    expect(session?.subjectRef).toBe("u1");
  });

  it("drops by sampleRate when the sampler rolls above the rate", async () => {
    const t = initConvexTest();
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const r = await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      sampleRate: 0.1,
      scope: "s",
    });
    expect(r).toBe("dropped");
    const metric = await t.query(api.queries.metric, { name: "e", scope: "s" });
    expect(metric.count).toBe(0);
  });

  it("keeps the event when the sampler rolls below the rate", async () => {
    const t = initConvexTest();
    vi.spyOn(Math, "random").mockReturnValue(0.05);
    const r = await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      sampleRate: 0.1,
      scope: "s",
      ts: DAY,
    });
    expect(r).toBe("tracked");
  });

  it("returns 'duplicate' when a dedupeKey is reused in the same scope", async () => {
    const t = initConvexTest();
    const first = await t.mutation(api.mutations.track, {
      dedupeKey: "k1",
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      ts: DAY,
    });
    expect(first).toBe("tracked");
    const second = await t.mutation(api.mutations.track, {
      dedupeKey: "k1",
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      ts: DAY,
    });
    expect(second).toBe("duplicate");
    const metric = await t.query(api.queries.metric, { name: "e", scope: "s" });
    expect(metric.count).toBe(1);
  });

  it("skips a declared dimension absent from props", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: ["plan", "missing"],
      granularities: ["day"],
      name: "e",
      props: { plan: "pro" },
      scope: "s",
      ts: DAY,
    });
    const top = await t.query(api.queries.top, {
      dimension: "missing",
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

  it("keeps session time monotonic and reopens a closed session on new activity", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", sessionIdleMs: 1 });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      sessionRef: "same",
      ts: DAY + 1000,
    });
    await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      sessionRef: "same",
      ts: DAY,
    });
    const session = await t.run(async (ctx) =>
      ctx.db
        .query("sessions")
        .withIndex("by_scope_session", (q) =>
          q.eq("scope", "s").eq("sessionRef", "same"),
        )
        .unique(),
    );
    expect(session?.lastTs).toBe(DAY + 1000);
    expect(session?.endTs).toBeUndefined();
  });

  it("rate-limits identical session refs independently by scope", async () => {
    const t = initConvexTest();
    for (const index of range(0, 10)) {
      expect(
        await t.mutation(api.mutations.track, {
          dimensions: [],
          granularities: ["day"],
          name: "e",
          scope: "a",
          sessionRef: "same",
          ts: DAY + index,
        }),
      ).toBe("tracked");
    }
    expect(
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "b",
        sessionRef: "same",
        ts: DAY,
      }),
    ).toBe("tracked");
  });

  it("rate-limits per sessionRef once the bucket is exhausted", async () => {
    const t = initConvexTest();
    let dropped = 0;
    for (const index of range(0, 30)) {
      const r = await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "s",
        sessionRef: "burst",
        ts: DAY + index,
      });
      if (r === "dropped") dropped++;
    }
    expect(dropped).toBeGreaterThan(0);
  });

  it("allows exactly 10 quick events per (scope, sessionRef), then drops", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(DAY);
      const t = initConvexTest();
      const send = (scope: string) =>
        t.mutation(api.mutations.track, {
          dimensions: [],
          granularities: ["day"],
          name: "e",
          scope,
          sessionRef: "same",
          ts: DAY,
        });
      const results: string[] = [];
      await inSequence(range(0, 11), async () => {
        results.push(await send("a"));
      });
      expect(results).toEqual([
        ...Array.from({ length: 10 }).fill("tracked"),
        "dropped",
      ]);
      expect(await send("b")).toBe("tracked");
      const metric = await t.query(api.queries.metric, {
        name: "e",
        scope: "a",
      });
      expect(metric.count).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never rate-limits events without a sessionRef", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(DAY);
      const t = initConvexTest();
      await inSequence(range(0, 20), async () => {
        expect(
          await t.mutation(api.mutations.track, {
            dimensions: [],
            granularities: ["day"],
            name: "e",
            scope: "s",
            ts: DAY,
          }),
        ).toBe("tracked");
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats the same dedupeKey in another scope as a new event", async () => {
    const t = initConvexTest();
    const arguments_ = {
      dedupeKey: "k1",
      dimensions: [],
      granularities: [] as [],
      name: "e",
      ts: DAY,
    };
    expect(
      await t.mutation(api.mutations.track, { ...arguments_, scope: "a" }),
    ).toBe("tracked");
    expect(
      await t.mutation(api.mutations.track, { ...arguments_, scope: "b" }),
    ).toBe("tracked");
    expect(
      await t.mutation(api.mutations.track, { ...arguments_, scope: "a" }),
    ).toBe("duplicate");
  });

  it("rolls up boolean/number/null scalar prop values via valueKey", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: ["ok", "n", "missing"],
      granularities: ["day"],
      name: "e",
      // eslint-disable-next-line unicorn/no-null -- null is a valid prop value; this test sends one
      props: { missing: null, n: 5, ok: true },
      scope: "s",
      ts: DAY,
    });
    const top = await t.query(api.queries.top, {
      dimension: "ok",
      name: "e",
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "true" }]);
    const top2 = await t.query(api.queries.top, {
      dimension: "n",
      name: "e",
      scope: "s",
    });
    expect(top2.rows).toEqual([{ count: 1, value: "5" }]);
    const top3 = await t.query(api.queries.top, {
      dimension: "missing",
      name: "e",
      scope: "s",
    });
    expect(top3.rows).toEqual([{ count: 1, value: "null" }]);
  });
});
