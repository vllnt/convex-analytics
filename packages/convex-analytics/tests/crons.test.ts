/// <reference types="vite/client" />
import { describe, it, expect, vi } from "vitest";
import { api, internal } from "../src/component/_generated/api.js";
import crons from "../src/component/crons.js";
import { guardBackfillSize } from "../src/component/internal_mutations.js";
import { initConvexTest } from "./test-helpers.js";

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
      name: "internal_mutations:closeSessions",
      args: [{}],
      schedule: { type: "interval", minutes: 30 },
    });
    expect(crons.crons["analytics:prune-events"]).toEqual({
      name: "internal_mutations:prune",
      args: [{}],
      schedule: { type: "interval", hours: 24 },
    });
  });
});

describe("configure / configSet", () => {
  it("persists retention/sampling/idle, inserting then patching", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, {
      scope: "s", retentionDays: 30, sampleRate: 0.5, sessionIdleMs: 1000,
    });
    expect(await t.query(api.queries.configGet, { scope: "s", key: "retentionDays" })).toBe("30");
    expect(await t.query(api.queries.configGet, { scope: "s", key: "sampleRate" })).toBe("0.5");
    expect(await t.query(api.queries.configGet, { scope: "s", key: "sessionIdleMs" })).toBe("1000");

    await t.mutation(api.mutations.configure, { scope: "s", retentionDays: 7 });
    expect(await t.query(api.queries.configGet, { scope: "s", key: "retentionDays" })).toBe("7");
  });

  it("writes nothing when configure is called with no fields", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "empty" });
    const rows = await t.run(async (ctx) =>
      ctx.db.query("config").withIndex("by_scope_key", (q) => q.eq("scope", "empty")).collect(),
    );
    expect(rows).toHaveLength(0);
  });

  it("configSet patches an existing key", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configSet, { scope: "s", key: "k", value: "1" });
    await t.mutation(api.mutations.configSet, { scope: "s", key: "k", value: "2" });
    expect(await t.query(api.queries.configGet, { scope: "s", key: "k" })).toBe("2");
  });
});

describe("prune", () => {
  it("deletes raw events older than retentionDays, keeps rollups", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", retentionDays: 30 });
    const old = Date.now() - 60 * 86400000;
    const fresh = Date.now() - 1000;
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", ts: old, dimensions: [], granularities: ["day"],
    });
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", ts: fresh, dimensions: [], granularities: ["day"],
    });

    const res = await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    expect(res.deleted).toBe(1);

    const page = await t.query(api.queries.list, {
      scope: "s", name: "e", paginationOpts: { numItems: 10, cursor: null },
    });
    expect(page.page).toHaveLength(1);
    expect(page.page[0]!.ts).toBe(fresh);
    expect((await t.query(api.queries.metric, { scope: "s", name: "e" })).count).toBe(2);
    // The day rollup rows survive too, not only the lifetime counter.
    expect((await t.query(api.queries.metric, { scope: "s", name: "e", range: {} })).count).toBe(2);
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
    await t.mutation(api.mutations.configure, { scope: "s", retentionDays: 30 });
    const args = {
      scope: "s", name: "e", dedupeKey: "k", dimensions: [], granularities: [] as [],
    };
    expect(
      await t.mutation(api.mutations.track, { ...args, ts: Date.now() - 60 * 86400000 }),
    ).toBe("tracked");
    expect(await t.mutation(api.mutations.track, args)).toBe("duplicate");
    await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    expect(await t.mutation(api.mutations.track, args)).toBe("tracked");
  });

  it("deletes past a full page by rescheduling until no stale event is left", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 200 * 86400000;
      await t.run(async (ctx) => {
        for (let seq = 0; seq < 501; seq++) {
          await ctx.db.insert("events", { scope: "s", name: "e", props: {}, ts: old, seq });
        }
      });
      expect((await t.mutation(internal.internal_mutations.prune, { scope: "s" })).deleted)
        .toBe(500);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const left = await t.run(async (ctx) =>
        ctx.db.query("events").withIndex("by_scope_ts", (q) => q.eq("scope", "s")).collect(),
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
      const old = Date.now() - 200 * 86400000;
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", ts: old, dimensions: [], granularities: ["day"],
      });
      const res = await t.mutation(internal.internal_mutations.prune, {});
      expect(res.deleted).toBe(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const page = await t.query(api.queries.list, {
        scope: "s", name: "e", paginationOpts: { numItems: 10, cursor: null },
      });
      expect(page.page).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reschedules a full bounded deletion page", async () => {
    const t = initConvexTest();
    const old = Date.now() - 200 * 86400000;
    await t.run(async (ctx) => {
      await Promise.all(
        Array.from({ length: 500 }, (_, seq) =>
          ctx.db.insert("events", {
            scope: "s", name: "e", props: {}, ts: old, seq,
          }),
        ),
      );
    });
    expect(
      (await t.mutation(internal.internal_mutations.prune, { scope: "s" })).deleted,
    ).toBe(500);
  });

  it("paginates scope discovery instead of collecting the registry", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      await t.run(async (ctx) => {
        await Promise.all(
          Array.from({ length: 101 }, (_, index) =>
            ctx.db.insert("scopes", { scope: `scope-${String(index).padStart(3, "0")}` }),
          ),
        );
        // One stale event in the first page of scopes and one in the scope past it.
        const old = Date.now() - 200 * 86400000;
        for (const scope of ["scope-000", "scope-100"]) {
          await ctx.db.insert("events", { scope, name: "e", props: {}, ts: old, seq: 0 });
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
      await ctx.db.insert("config", { scope: "s", key: "retentionDays", value: "nope" });
    });
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", ts: Date.now(), dimensions: [], granularities: ["day"],
    });
    const res = await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    expect(res.deleted).toBe(0);
  });
});

describe("prune sessions", () => {
  it("deletes closed sessions whose last event is past retentionDays, keeps the rest", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", retentionDays: 1 });
    const old = Date.now() - 10 * 86400000;
    const track = (sessionRef: string, ts: number) =>
      t.mutation(api.mutations.track, {
        scope: "s", name: "e", sessionRef, ts, dimensions: [], granularities: ["day"],
      });
    await track("old", old);
    await track("recent", Date.now() - 2 * 60 * 60 * 1000);
    await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" });
    await track("open", old);
    await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    const sessions = await t.run(async (ctx) => ctx.db.query("sessions").collect());
    // "recent" is closed but inside retention; "open" is not closed yet (closeSessions runs first).
    expect(sessions.map((s) => s.sessionRef).sort()).toEqual(["open", "recent"]);
  });

  it("reschedules until every stale closed session is deleted", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 200 * 86400000;
      await t.run(async (ctx) => {
        for (let i = 0; i < 501; i++) {
          await ctx.db.insert("sessions", {
            scope: "s", sessionRef: `s${i}`, startTs: old, lastTs: old, endTs: old, eventCount: 1,
          });
        }
      });
      expect((await t.mutation(internal.internal_mutations.prune, { scope: "s" })).deleted).toBe(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run(async (ctx) => ctx.db.query("sessions").collect())).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("closeSessions", () => {
  it("closes sessions idle past the timeout and leaves active ones open", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", sessionIdleMs: 1000 });
    const old = Date.now() - 60000;
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", sessionRef: "idle", ts: old, dimensions: [], granularities: ["day"],
    });
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", sessionRef: "active", ts: Date.now(), dimensions: [], granularities: ["day"],
    });

    const res = await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" });
    expect(res.closed).toBe(1);

    const idle = await t.run(async (ctx) =>
      ctx.db.query("sessions").withIndex("by_scope_session", (q) =>
        q.eq("scope", "s").eq("sessionRef", "idle"),
      ).unique(),
    );
    expect(idle!.endTs).toBe(old);
  });

  it("reschedules a full bounded session page", async () => {
    const t = initConvexTest();
    const old = Date.now() - 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await Promise.all(
        Array.from({ length: 500 }, (_, index) =>
          ctx.db.insert("sessions", {
            scope: "s", sessionRef: `session-${index}`, startTs: old,
            lastTs: old, eventCount: 1,
          }),
        ),
      );
    });
    expect(
      (await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" })).closed,
    ).toBe(500);
  });

  it("is idempotent — a second run closes nothing more", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", sessionIdleMs: 1 });
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", sessionRef: "x", ts: Date.now() - 100000,
      dimensions: [], granularities: ["day"],
    });
    expect((await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" })).closed).toBe(1);
    expect((await t.mutation(internal.internal_mutations.closeSessions, { scope: "s" })).closed).toBe(0);
  });

  it("paginates scope discovery for session maintenance", async () => {
    vi.useFakeTimers();
    try {
      const t = initConvexTest();
      const old = Date.now() - 60 * 60 * 1000;
      await t.run(async (ctx) => {
        await Promise.all(
          Array.from({ length: 101 }, (_, index) =>
            ctx.db.insert("scopes", { scope: `scope-${String(index).padStart(3, "0")}` }),
          ),
        );
        for (const scope of ["scope-000", "scope-100"]) {
          await ctx.db.insert("sessions", {
            scope, sessionRef: "x", startTs: old, lastTs: old, eventCount: 1,
          });
        }
      });
      await t.mutation(internal.internal_mutations.closeSessions, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const sessions = await t.run(async (ctx) => ctx.db.query("sessions").collect());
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
        scope: "s", name: "e", sessionRef: "old", ts: Date.now() - 60 * 60 * 1000,
        dimensions: [], granularities: ["day"],
      });
      const res = await t.mutation(internal.internal_mutations.closeSessions, {});
      expect(res.closed).toBe(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const session = await t.run(async (ctx) =>
        ctx.db.query("sessions").withIndex("by_scope_session", (q) =>
          q.eq("scope", "s").eq("sessionRef", "old"),
        ).unique(),
      );
      expect(session?.endTs).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("backfill", () => {
  it("fails closed before replacing rollups when the retained input is truncated", () => {
    expect(() => guardBackfillSize(30000)).not.toThrow();
    expect(() => guardBackfillSize(30001)).toThrow(/existing rollups were preserved/);
  });

  it("re-derives rollups from raw events (idempotent, replaces existing)", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { plan: "pro" }, ts: D(1),
      dimensions: [], granularities: ["day"],
    });
    await t.mutation(api.mutations.track, {
      scope: "s", name: "e", props: { plan: "pro" }, ts: D(1),
      dimensions: [], granularities: ["day"],
    });
    expect((await t.query(api.queries.top, { scope: "s", name: "e", dimension: "plan" })).rows).toEqual([]);

    const res = await t.mutation(internal.internal_mutations.backfill, {
      scope: "s", name: "e", dimensions: ["plan", "missing"], granularities: ["hour", "day"],
    });
    expect(res.events).toBe(2);
    expect((await t.query(api.queries.top, { scope: "s", name: "e", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 2 }]);

    const again = await t.mutation(internal.internal_mutations.backfill, {
      scope: "s", name: "e", dimensions: ["plan"], granularities: [],
    });
    expect(again.events).toBe(2);
    expect((await t.query(api.queries.top, { scope: "s", name: "e", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 2 }]);
  });

  it("leaves the lifetime counter alone and drops buckets whose raw events were pruned", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.configure, { scope: "s", retentionDays: 30 });
    const old = Date.now() - 60 * 86400000;
    for (const ts of [old, Date.now() - 1000]) {
      await t.mutation(api.mutations.track, {
        scope: "s", name: "e", ts, dimensions: [], granularities: ["day"],
      });
    }
    await t.mutation(internal.internal_mutations.prune, { scope: "s" });
    await t.mutation(internal.internal_mutations.backfill, {
      scope: "s", name: "e", dimensions: [], granularities: ["day"],
    });
    expect((await t.query(api.queries.metric, { scope: "s", name: "e" })).count).toBe(2);
    expect((await t.query(api.queries.metric, { scope: "s", name: "e", range: {} })).count).toBe(1);
    expect(
      (await t.query(api.queries.metric, { scope: "s", name: "e", range: { to: old } })).count,
    ).toBe(0);
  });
});
