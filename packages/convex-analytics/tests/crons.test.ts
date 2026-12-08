/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";

import { api, internal } from "../src/component/_generated/api.js";
import crons from "../src/component/crons.js";
import { guardBackfillSize } from "../src/component/internal_mutations.js";

import { FIRST_CURSOR, initConvexTest, range } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("cron registration", () => {
  it("registers session closure and event retention maintenance", () => {
    expect(Object.keys(crons.crons)).toEqual([
      "analytics:close-sessions",
      "analytics:prune-events",
    ]);
  });

  it("closes sessions every 30 minutes and prunes events every 24 hours", () => {
    expect(crons.crons["analytics:close-sessions"]).toEqual({
      args: [{}],
      name: "internal_mutations:closeSessions",
      schedule: { minutes: 30, type: "interval" },
    });
    expect(crons.crons["analytics:prune-events"]).toEqual({
      args: [{}],
      name: "internal_mutations:prune",
      schedule: { hours: 24, type: "interval" },
    });
  });
});

describe("configure / configSet", () => {
  it("persists retention/sampling/idle, inserting then patching", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, {
      retentionDays: 30,
      sampleRate: 0.5,
      scope: "s",
      sessionIdleMs: 1000,
    });
    expect(
      await t.query(api.queries.configGet, {
        key: "retentionDays",
        scope: "s",
      }),
    ).toBe("30");
    expect(
      await t.query(api.queries.configGet, { key: "sampleRate", scope: "s" }),
    ).toBe("0.5");
    expect(
      await t.query(api.queries.configGet, {
        key: "sessionIdleMs",
        scope: "s",
      }),
    ).toBe("1000");

    await t.mutation(api.mutations.configure, { retentionDays: 7, scope: "s" });
    expect(
      await t.query(api.queries.configGet, {
        key: "retentionDays",
        scope: "s",
      }),
    ).toBe("7");
  });

  it("writes nothing when configure is called with no fields", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "empty" });
    const rows = await t.run(async (ctx) =>
      ctx.db
        .query("config")
        .withIndex("by_scope_key", (q) => q.eq("scope", "empty"))
        .collect(),
    );
    expect(rows).toHaveLength(0);
  });

  it("configSet patches an existing key", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configSet, {
      key: "k",
      scope: "s",
      value: "1",
    });
    await t.mutation(api.mutations.configSet, {
      key: "k",
      scope: "s",
      value: "2",
    });
    expect(await t.query(api.queries.configGet, { key: "k", scope: "s" })).toBe(
      "2",
    );
  });
});

describe("prune", () => {
  it("deletes raw events older than retentionDays, keeps rollups", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, {
      retentionDays: 30,
      scope: "s",
    });
    const old = Date.now() - 60 * 86_400_000;
    const fresh = Date.now() - 1000;
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      ts: old,
    });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      ts: fresh,
    });

    const result = await t.mutation(internal.internal_mutations.prune, {
      scope: "s",
    });
    expect(result.deleted).toBe(1);

    const page = await t.query(api.queries.list, {
      name: "e",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "s",
    });
    expect(page.page).toHaveLength(1);
    expect(page.page[0]?.ts).toBe(fresh);
    const metric = await t.query(api.queries.metric, { name: "e", scope: "s" });
    expect(metric.count).toBe(2);
    // The day rollup rows survive too, not only the lifetime counter.
    const metric2 = await t.query(api.queries.metric, {
      name: "e",
      range: {},
      scope: "s",
    });
    expect(metric2.count).toBe(2);
    const rollups = await t.run(async (ctx) =>
      ctx.db
        .query("rollups")
        .withIndex("by_scope_name_gran_bucket_dim", (q) =>
          q.eq("scope", "s").eq("name", "e").eq("granularity", "day"),
        )
        .collect(),
    );
    expect(rollups.map((r) => r.count)).toEqual([1, 1]);
  });

  it("lets a dedupeKey track again once its event is pruned", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, {
      retentionDays: 30,
      scope: "s",
    });
    const arguments_ = {
      dedupeKey: "k",
      dimensions: [],
      granularities: [] as [],
      name: "e",
      scope: "s",
    };
    expect(
      await t.mutation(api.mutations.track, {
        ...arguments_,
        ts: Date.now() - 60 * 86_400_000,
      }),
    ).toBe("tracked");
    expect(await t.mutation(api.mutations.track, arguments_)).toBe("duplicate");
    await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    expect(await t.mutation(api.mutations.track, arguments_)).toBe("tracked");
  });

  it("deletes past a full page by rescheduling until no stale event is left", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 200 * 86_400_000;
      await t.run(async (ctx) => {
        for (const seq of range(0, 501)) {
          await ctx.db.insert("events", {
            name: "e",
            props: {},
            scope: "s",
            seq,
            ts: old,
          });
        }
      });
      const prune = await t.mutation(internal.internal_mutations.prune, {
        scope: "s",
      });
      expect(prune.deleted).toBe(500);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const left = await t.run(async (ctx) =>
        ctx.db
          .query("events")
          .withIndex("by_scope_ts", (q) => q.eq("scope", "s"))
          .collect(),
      );
      expect(left).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the default retention (90d) and discovers zero-config scopes", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 200 * 86_400_000;
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "s",
        ts: old,
      });
      const result = await t.mutation(internal.internal_mutations.prune, {});
      expect(result.deleted).toBe(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const page = await t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
        scope: "s",
      });
      expect(page.page).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reschedules a full bounded deletion page", async () => {
    const t = initConvexTest();
    const old = Date.now() - 200 * 86_400_000;
    await t.run(async (ctx) => {
      await Promise.all(
        Array.from({ length: 500 }, (_, seq) =>
          ctx.db.insert("events", {
            name: "e",
            props: {},
            scope: "s",
            seq,
            ts: old,
          }),
        ),
      );
    });
    const prune = await t.mutation(internal.internal_mutations.prune, {
      scope: "s",
    });
    expect(prune.deleted).toBe(500);
  });

  it("paginates scope discovery instead of collecting the registry", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      await t.run(async (ctx) => {
        await Promise.all(
          Array.from({ length: 101 }, (_, index) =>
            ctx.db.insert("scopes", {
              scope: `scope-${String(index).padStart(3, "0")}`,
            }),
          ),
        );
        // One stale event in the first page of scopes and one in the scope past it.
        const old = Date.now() - 200 * 86_400_000;
        for (const scope of ["scope-000", "scope-100"]) {
          await ctx.db.insert("events", {
            name: "e",
            props: {},
            scope,
            seq: 0,
            ts: old,
          });
        }
      });
      await t.mutation(internal.internal_mutations.prune, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const left = await t.run(async (ctx) => ctx.db.query("events").collect());
      expect(left).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the default when retentionDays is non-numeric, deletes nothing when fresh", async () => {
    const t = initConvexTest();
    await t.run(async (ctx) => {
      await ctx.db.insert("config", {
        key: "retentionDays",
        scope: "s",
        value: "nope",
      });
    });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      ts: Date.now(),
    });
    const result = await t.mutation(internal.internal_mutations.prune, {
      scope: "s",
    });
    expect(result.deleted).toBe(0);
  });
});

describe("prune sessions", () => {
  it("deletes closed sessions whose last event is past retentionDays, keeps the rest", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { retentionDays: 1, scope: "s" });
    const old = Date.now() - 10 * 86_400_000;
    const track = (sessionRef: string, ts: number) =>
      t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "s",
        sessionRef,
        ts,
      });
    await track("old", old);
    await track("recent", Date.now() - 2 * 60 * 60 * 1000);
    await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" });
    await track("open", old);
    await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    const sessions = await t.run(async (ctx) =>
      ctx.db.query("sessions").collect(),
    );
    // "recent" is closed but inside retention; "open" is not closed yet (closeSessions runs first).
    expect(sessions.map((s) => s.sessionRef).sort()).toEqual([
      "open",
      "recent",
    ]);
  });

  it("reschedules until every stale closed session is deleted", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 200 * 86_400_000;
      await t.run(async (ctx) => {
        for (const index of range(0, 501)) {
          await ctx.db.insert("sessions", {
            endTs: old,
            eventCount: 1,
            lastTs: old,
            scope: "s",
            sessionRef: `s${index}`,
            startTs: old,
          });
        }
      });
      const prune = await t.mutation(internal.internal_mutations.prune, {
        scope: "s",
      });
      expect(prune.deleted).toBe(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(
        await t.run(async (ctx) => ctx.db.query("sessions").collect()),
      ).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("closeSessions", () => {
  it("closes sessions idle past the timeout and leaves active ones open", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, {
      scope: "s",
      sessionIdleMs: 1000,
    });
    const old = Date.now() - 60_000;
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      sessionRef: "idle",
      ts: old,
    });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      sessionRef: "active",
      ts: Date.now(),
    });

    const result = await t.mutation(internal.internal_mutations.closeSessions, {
      scope: "s",
    });
    expect(result.closed).toBe(1);

    const idle = await t.run(async (ctx) =>
      ctx.db
        .query("sessions")
        .withIndex("by_scope_session", (q) =>
          q.eq("scope", "s").eq("sessionRef", "idle"),
        )
        .unique(),
    );
    expect(idle?.endTs).toBe(old);
  });

  it("reschedules a full bounded session page", async () => {
    const t = initConvexTest();
    const old = Date.now() - 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await Promise.all(
        Array.from({ length: 500 }, (_, index) =>
          ctx.db.insert("sessions", {
            eventCount: 1,
            lastTs: old,
            scope: "s",
            sessionRef: `session-${index}`,
            startTs: old,
          }),
        ),
      );
    });
    const closeSessions = await t.mutation(
      internal.internal_mutations.closeSessions,
      {
        scope: "s",
      },
    );
    expect(closeSessions.closed).toBe(500);
  });

  it("is idempotent — a second run closes nothing more", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", sessionIdleMs: 1 });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
      sessionRef: "x",
      ts: Date.now() - 100_000,
    });
    const closeSessions = await t.mutation(
      internal.internal_mutations.closeSessions,
      {
        scope: "s",
      },
    );
    expect(closeSessions.closed).toBe(1);
    const closeSessions2 = await t.mutation(
      internal.internal_mutations.closeSessions,
      {
        scope: "s",
      },
    );
    expect(closeSessions2.closed).toBe(0);
  });

  it("paginates scope discovery for session maintenance", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 60 * 60 * 1000;
      await t.run(async (ctx) => {
        await Promise.all(
          Array.from({ length: 101 }, (_, index) =>
            ctx.db.insert("scopes", {
              scope: `scope-${String(index).padStart(3, "0")}`,
            }),
          ),
        );
        for (const scope of ["scope-000", "scope-100"]) {
          await ctx.db.insert("sessions", {
            eventCount: 1,
            lastTs: old,
            scope,
            sessionRef: "x",
            startTs: old,
          });
        }
      });
      await t.mutation(internal.internal_mutations.closeSessions, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const sessions = await t.run(async (ctx) =>
        ctx.db.query("sessions").collect(),
      );
      expect(sessions.map((s) => s.endTs)).toEqual([old, old]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the default idle timeout across zero-config scopes when scope omitted", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "s",
        sessionRef: "old",
        ts: Date.now() - 60 * 60 * 1000,
      });
      const result = await t.mutation(
        internal.internal_mutations.closeSessions,
        {},
      );
      expect(result.closed).toBe(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const session = await t.run(async (ctx) =>
        ctx.db
          .query("sessions")
          .withIndex("by_scope_session", (q) =>
            q.eq("scope", "s").eq("sessionRef", "old"),
          )
          .unique(),
      );
      expect(session?.endTs).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("backfill", () => {
  it("fails closed before replacing rollups when the retained input is truncated", () => {
    expect(() => {
      guardBackfillSize(30_000);
    }).not.toThrow();
    expect(() => {
      guardBackfillSize(30_001);
    }).toThrow(/existing rollups were preserved/);
  });

  it("re-derives rollups from raw events (idempotent, replaces existing)", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      props: { plan: "pro" },
      scope: "s",
      ts: D(1),
    });
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      props: { plan: "pro" },
      scope: "s",
      ts: D(1),
    });
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top.rows).toEqual([]);

    const result = await t.mutation(internal.internal_mutations.backfill, {
      dimensions: ["plan", "missing"],
      granularities: ["hour", "day"],
      name: "e",
      scope: "s",
    });
    expect(result.events).toBe(2);
    const top2 = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top2.rows).toEqual([{ count: 2, value: "pro" }]);

    const again = await t.mutation(internal.internal_mutations.backfill, {
      dimensions: ["plan"],
      granularities: [],
      name: "e",
      scope: "s",
    });
    expect(again.events).toBe(2);
    const top3 = await t.query(api.queries.top, {
      dimension: "plan",
      name: "e",
      scope: "s",
    });
    expect(top3.rows).toEqual([{ count: 2, value: "pro" }]);
  });

  it("leaves the lifetime counter alone and drops buckets whose raw events were pruned", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, {
      retentionDays: 30,
      scope: "s",
    });
    const old = Date.now() - 60 * 86_400_000;
    for (const ts of [old, Date.now() - 1000]) {
      await t.mutation(api.mutations.track, {
        dimensions: [],
        granularities: ["day"],
        name: "e",
        scope: "s",
        ts,
      });
    }
    await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    await t.mutation(internal.internal_mutations.backfill, {
      dimensions: [],
      granularities: ["day"],
      name: "e",
      scope: "s",
    });
    const metric = await t.query(api.queries.metric, { name: "e", scope: "s" });
    expect(metric.count).toBe(2);
    const metric2 = await t.query(api.queries.metric, {
      name: "e",
      range: {},
      scope: "s",
    });
    expect(metric2.count).toBe(1);
    const metric3 = await t.query(api.queries.metric, {
      name: "e",
      range: { to: old },
      scope: "s",
    });
    expect(metric3.count).toBe(0);
  });
});
