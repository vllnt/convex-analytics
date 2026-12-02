/// <reference types="vite/client" />
import { describe, it, expect, vi, afterEach } from "vitest";
import { api, internal } from "../src/component/_generated/api.js";
import { AnalyticsClient, type SessionPage } from "../src/client/index.js";
import { initConvexTest } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);
const MIN = 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
});

/** Track one event per `[sessionRef, subjectRef, ts]` in scope `"default"`. */
async function trackAll(
  t: ReturnType<typeof initConvexTest>,
  rows: Array<[sessionRef: string, subjectRef: string | undefined, ts: number]>,
): Promise<void> {
  for (const [sessionRef, subjectRef, ts] of rows) {
    await t.mutation(api.mutations.track, {
      scope: "default", name: "view", sessionRef, subjectRef, props: {}, ts,
      dimensions: [], granularities: ["day"],
    });
  }
}

describe("sessions read API (analytics-3: sessions were written but never read)", () => {
  it("the client reads what track writes: one session, a subject's sessions, sessions by time", async () => {
    const t = initConvexTest();
    const analytics = new AnalyticsClient(api);
    await trackAll(t, [
      ["s1", "u1", D(1)],
      ["s1", "u1", D(1) + 5 * MIN],
      ["s2", "u2", D(2)],
      ["s3", "u1", D(3)],
    ]);

    expect(await t.run((ctx) => analytics.session(ctx, "s1"))).toEqual({
      scope: "default",
      sessionRef: "s1",
      subjectRef: "u1",
      startTs: D(1),
      lastTs: D(1) + 5 * MIN,
      eventCount: 2,
    });

    const mine = await t.run((ctx) =>
      analytics.sessions(ctx, { numItems: 10, cursor: null }, { subjectRef: "u1" }),
    );
    expect(mine.page.map((s) => s.sessionRef)).toEqual(["s3", "s1"]);
    expect(mine.isDone).toBe(true);

    const day2 = await t.run((ctx) =>
      analytics.sessions(ctx, { numItems: 10, cursor: null }, { range: { from: D(2), to: D(3) } }),
    );
    expect(day2.page.map((s) => s.sessionRef)).toEqual(["s3", "s2"]);
  });

  it("returns null for an unknown session and a scope's own rows only", async () => {
    const t = initConvexTest();
    await trackAll(t, [["s1", "u1", D(1)]]);
    expect(await t.query(api.queries.session, { scope: "default", sessionRef: "nope" })).toBeNull();
    expect(await t.query(api.queries.session, { scope: "other", sessionRef: "s1" })).toBeNull();
    const page = await t.query(api.queries.sessions, {
      scope: "other", paginationOpts: { numItems: 10, cursor: null },
    });
    expect(page).toEqual({ page: [], isDone: true, continueCursor: "" });
  });

  it("shows endTs once closeSessions closed the session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(D(1));
    const t = initConvexTest();
    await trackAll(t, [["s1", undefined, D(1)]]);
    const open = await t.query(api.queries.session, { scope: "default", sessionRef: "s1" });
    expect(open).not.toHaveProperty("endTs");
    expect(open).not.toHaveProperty("subjectRef");
    vi.setSystemTime(D(1) + 31 * MIN);
    await t.mutation(internal.internal_mutations.closeSessions, { scope: "default" });
    expect(
      await t.query(api.queries.session, { scope: "default", sessionRef: "s1" }),
    ).toMatchObject({ endTs: D(1), lastTs: D(1) });
  });

  it("pages newest start first without skipping or repeating sessions that share a startTs", async () => {
    const t = initConvexTest();
    // Seven sessions, three per startTs, for one subject and for the scope.
    await t.run(async (ctx) => {
      for (let i = 0; i < 7; i++) {
        const startTs = D(1) + Math.floor(i / 3);
        await ctx.db.insert("sessions", {
          scope: "default", sessionRef: `s${i}`, subjectRef: "u1",
          startTs, lastTs: startTs, eventCount: 1,
        });
      }
    });
    for (const subjectRef of [undefined, "u1"]) {
      const refs: string[] = [];
      const starts: number[] = [];
      let cursor: string | null = null;
      let isDone = false;
      let pages = 0;
      while (!isDone) {
        const page: SessionPage = await t.query(api.queries.sessions, {
          scope: "default", subjectRef, paginationOpts: { numItems: 2, cursor },
        });
        refs.push(...page.page.map((s) => s.sessionRef));
        starts.push(...page.page.map((s) => s.startTs));
        cursor = page.continueCursor;
        isDone = page.isDone;
        pages++;
      }
      expect(pages).toBe(4);
      expect(new Set(refs).size).toBe(7);
      expect(starts).toEqual([...starts].sort((a, b) => b - a));
    }
  });

  it("a page inside one startTs group reads only that group", async () => {
    const t = initConvexTest();
    await t.run(async (ctx) => {
      for (const sessionRef of ["x", "y", "z"]) {
        await ctx.db.insert("sessions", {
          scope: "default", sessionRef, subjectRef: "u1", startTs: D(1), lastTs: D(1), eventCount: 1,
        });
      }
    });
    for (const subjectRef of [undefined, "u1"]) {
      const refs: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 3; i++) {
        const page: SessionPage = await t.query(api.queries.sessions, {
          scope: "default", subjectRef, paginationOpts: { numItems: 1, cursor },
        });
        refs.push(...page.page.map((s) => s.sessionRef));
        expect(page.isDone).toBe(i === 2);
        cursor = page.continueCursor;
      }
      expect(refs).toEqual(["z", "y", "x"]);
    }
  });

  it("range bounds are inclusive, combine with subjectRef, and resume within the range", async () => {
    const t = initConvexTest();
    await trackAll(t, [
      ["a", "u1", D(1)],
      ["b", "u1", D(2)],
      ["c", "u2", D(2)],
      ["d", "u1", D(3)],
      ["e", "u1", D(4)],
    ]);
    const first = await t.query(api.queries.sessions, {
      scope: "default", subjectRef: "u1", range: { from: D(2), to: D(3) },
      paginationOpts: { numItems: 1, cursor: null },
    });
    expect(first.page.map((s) => s.sessionRef)).toEqual(["d"]);
    expect(first.isDone).toBe(false);
    const second = await t.query(api.queries.sessions, {
      scope: "default", subjectRef: "u1", range: { from: D(2), to: D(3) },
      paginationOpts: { numItems: 1, cursor: first.continueCursor },
    });
    expect(second.page.map((s) => s.sessionRef)).toEqual(["b"]);
    expect(second.isDone).toBe(true);
    const fromOnly = await t.query(api.queries.sessions, {
      scope: "default", range: { from: D(3) }, paginationOpts: { numItems: 10, cursor: null },
    });
    expect(fromOnly.page.map((s) => s.sessionRef)).toEqual(["e", "d"]);
    const toOnly = await t.query(api.queries.sessions, {
      scope: "default", range: { to: D(1) }, paginationOpts: { numItems: 10, cursor: null },
    });
    expect(toOnly.page.map((s) => s.sessionRef)).toEqual(["a"]);
  });

  it("clamps numItems to 1,000 and stays within Convex read limits", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await t.run(async (ctx) => {
      for (let i = 0; i < 1001; i++) {
        await ctx.db.insert("sessions", {
          scope: "default", sessionRef: `s${i}`, startTs: D(1), lastTs: D(1), eventCount: 1,
        });
      }
    });
    const page = await t.query(api.queries.sessions, {
      scope: "default", paginationOpts: { numItems: 5000, cursor: null },
    });
    expect(page.page).toHaveLength(1000);
    expect(page.isDone).toBe(false);
    const rest = await t.query(api.queries.sessions, {
      scope: "default", paginationOpts: { numItems: 5000, cursor: page.continueCursor },
    });
    expect(rest.page).toHaveLength(1);
    expect(rest.isDone).toBe(true);
  }, 60000);

  it("rejects invalid input with typed errors", async () => {
    const t = initConvexTest();
    const code = (c: string) => expect.objectContaining({ data: expect.objectContaining({ code: c }) });
    const opts = { numItems: 10, cursor: null };
    await expect(t.query(api.queries.session, { scope: "", sessionRef: "s" })).rejects.toEqual(code("EMPTY_STRING"));
    await expect(t.query(api.queries.session, { scope: "s", sessionRef: "" })).rejects.toEqual(code("EMPTY_STRING"));
    await expect(t.query(api.queries.sessions, { scope: "", paginationOpts: opts })).rejects.toEqual(code("EMPTY_STRING"));
    await expect(
      t.query(api.queries.sessions, { scope: "s", subjectRef: "", paginationOpts: opts }),
    ).rejects.toEqual(code("EMPTY_STRING"));
    await expect(
      t.query(api.queries.sessions, { scope: "s", paginationOpts: { numItems: 0, cursor: null } }),
    ).rejects.toEqual(code("INVALID_COUNT"));
    await expect(
      t.query(api.queries.sessions, { scope: "s", range: { from: Number.NaN }, paginationOpts: opts }),
    ).rejects.toEqual(code("INVALID_TIMESTAMP"));
    await expect(
      t.query(api.queries.sessions, { scope: "s", paginationOpts: { numItems: 1, cursor: "x" } }),
    ).rejects.toEqual(
      expect.objectContaining({
        data: { code: "INVALID_CURSOR", message: "cursor is not a value returned by sessions" },
      }),
    );
  });
});
