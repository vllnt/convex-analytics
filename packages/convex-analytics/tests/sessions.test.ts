/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";

import { AnalyticsClient, type SessionPage } from "../src/client/index.js";
import { api, internal } from "../src/component/_generated/api.js";

import {
  allPages,
  FIRST_CURSOR,
  initConvexTest,
  range,
} from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);
const MIN = 60 * 1000;

afterEach(() => {
  vi.useRealTimers();
});

/** Track one event per `[sessionRef, subjectRef, ts]` in scope `"default"`. */
async function trackAll(
  t: ReturnType<typeof initConvexTest>,
  rows: [sessionRef: string, subjectRef: string | undefined, ts: number][],
): Promise<void> {
  for (const [sessionRef, subjectRef, ts] of rows) {
    await t.mutation(api.mutations.track, {
      dimensions: [],
      granularities: ["day"],
      name: "view",
      props: {},
      scope: "default",
      sessionRef,
      ...(subjectRef === undefined ? {} : { subjectRef }),
      ts,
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
      eventCount: 2,
      lastTs: D(1) + 5 * MIN,
      scope: "default",
      sessionRef: "s1",
      startTs: D(1),
      subjectRef: "u1",
    });

    const mine = await t.run((ctx) =>
      analytics.sessions(
        ctx,
        { cursor: FIRST_CURSOR, numItems: 10 },
        { subjectRef: "u1" },
      ),
    );
    expect(mine.page.map((s) => s.sessionRef)).toEqual(["s3", "s1"]);
    expect(mine.isDone).toBe(true);

    const day2 = await t.run((ctx) =>
      analytics.sessions(
        ctx,
        { cursor: FIRST_CURSOR, numItems: 10 },
        { range: { from: D(2), to: D(3) } },
      ),
    );
    expect(day2.page.map((s) => s.sessionRef)).toEqual(["s3", "s2"]);
  });

  it("returns null for an unknown session and a scope's own rows only", async () => {
    const t = initConvexTest();
    await trackAll(t, [["s1", "u1", D(1)]]);
    expect(
      await t.query(api.queries.session, {
        scope: "default",
        sessionRef: "nope",
      }),
    ).toBeNull();
    expect(
      await t.query(api.queries.session, { scope: "other", sessionRef: "s1" }),
    ).toBeNull();
    const page = await t.query(api.queries.sessions, {
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      scope: "other",
    });
    expect(page).toEqual({ continueCursor: "", isDone: true, page: [] });
  });

  it("shows endTs once closeSessions closed the session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(D(1));
    const t = initConvexTest();
    await trackAll(t, [["s1", undefined, D(1)]]);
    const open = await t.query(api.queries.session, {
      scope: "default",
      sessionRef: "s1",
    });
    expect(open).not.toHaveProperty("endTs");
    expect(open).not.toHaveProperty("subjectRef");
    vi.setSystemTime(D(1) + 31 * MIN);
    await t.mutation(internal.internal_mutations.closeSessions, {
      scope: "default",
    });
    expect(
      await t.query(api.queries.session, {
        scope: "default",
        sessionRef: "s1",
      }),
    ).toMatchObject({ endTs: D(1), lastTs: D(1) });
  });

  it("pages newest start first without skipping or repeating sessions that share a startTs", async () => {
    const t = initConvexTest();
    // Seven sessions, three per startTs, for one subject and for the scope.
    await t.run(async (ctx) => {
      for (const index of range(0, 7)) {
        const startTs = D(1) + Math.floor(index / 3);
        await ctx.db.insert("sessions", {
          eventCount: 1,
          lastTs: startTs,
          scope: "default",
          sessionRef: `s${index}`,
          startTs,
          subjectRef: "u1",
        });
      }
    });
    for (const subjectRef of [undefined, "u1"]) {
      const pages: SessionPage[] = await allPages(async (cursor) =>
        t.query(api.queries.sessions, {
          paginationOpts: { cursor, numItems: 2 },
          scope: "default",
          ...(subjectRef === undefined ? {} : { subjectRef }),
        }),
      );
      const references = pages.flatMap((page) =>
        page.page.map((s) => s.sessionRef),
      );
      const starts = pages.flatMap((page) => page.page.map((s) => s.startTs));
      expect(pages).toHaveLength(4);
      expect(new Set(references).size).toBe(7);
      expect(starts).toEqual([...starts].sort((a, b) => b - a));
    }
  });

  it("a page inside one startTs group reads only that group", async () => {
    const t = initConvexTest();
    await t.run(async (ctx) => {
      for (const sessionRef of ["x", "y", "z"]) {
        await ctx.db.insert("sessions", {
          eventCount: 1,
          lastTs: D(1),
          scope: "default",
          sessionRef,
          startTs: D(1),
          subjectRef: "u1",
        });
      }
    });
    for (const subjectRef of [undefined, "u1"]) {
      const references: string[] = [];
      let cursor: null | string = FIRST_CURSOR;
      for (const index of range(0, 3)) {
        const page: SessionPage = await t.query(api.queries.sessions, {
          paginationOpts: { cursor, numItems: 1 },
          scope: "default",
          ...(subjectRef === undefined ? {} : { subjectRef }),
        });
        references.push(...page.page.map((s) => s.sessionRef));
        expect(page.isDone).toBe(index === 2);
        cursor = page.continueCursor;
      }
      expect(references).toEqual(["z", "y", "x"]);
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
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 1 },
      range: { from: D(2), to: D(3) },
      scope: "default",
      subjectRef: "u1",
    });
    expect(first.page.map((s) => s.sessionRef)).toEqual(["d"]);
    expect(first.isDone).toBe(false);
    const second = await t.query(api.queries.sessions, {
      paginationOpts: { cursor: first.continueCursor, numItems: 1 },
      range: { from: D(2), to: D(3) },
      scope: "default",
      subjectRef: "u1",
    });
    expect(second.page.map((s) => s.sessionRef)).toEqual(["b"]);
    expect(second.isDone).toBe(true);
    const fromOnly = await t.query(api.queries.sessions, {
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      range: { from: D(3) },
      scope: "default",
    });
    expect(fromOnly.page.map((s) => s.sessionRef)).toEqual(["e", "d"]);
    const toOnly = await t.query(api.queries.sessions, {
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 10 },
      range: { to: D(1) },
      scope: "default",
    });
    expect(toOnly.page.map((s) => s.sessionRef)).toEqual(["a"]);
  });

  it("clamps numItems to 1,000 and stays within Convex read limits", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await t.run(async (ctx) => {
      for (const index of range(0, 1001)) {
        await ctx.db.insert("sessions", {
          eventCount: 1,
          lastTs: D(1),
          scope: "default",
          sessionRef: `s${index}`,
          startTs: D(1),
        });
      }
    });
    const page = await t.query(api.queries.sessions, {
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 5000 },
      scope: "default",
    });
    expect(page.page).toHaveLength(1000);
    expect(page.isDone).toBe(false);
    const rest = await t.query(api.queries.sessions, {
      paginationOpts: { cursor: page.continueCursor, numItems: 5000 },
      scope: "default",
    });
    expect(rest.page).toHaveLength(1);
    expect(rest.isDone).toBe(true);
  }, 60_000);

  it("rejects invalid input with typed errors", async () => {
    const t = initConvexTest();
    const code = (c: string): unknown =>
      expect.objectContaining({ data: expect.objectContaining({ code: c }) });
    const options = { cursor: FIRST_CURSOR, numItems: 10 };
    await expect(
      t.query(api.queries.session, { scope: "", sessionRef: "s" }),
    ).rejects.toEqual(code("EMPTY_STRING"));
    await expect(
      t.query(api.queries.session, { scope: "s", sessionRef: "" }),
    ).rejects.toEqual(code("EMPTY_STRING"));
    await expect(
      t.query(api.queries.sessions, { paginationOpts: options, scope: "" }),
    ).rejects.toEqual(code("EMPTY_STRING"));
    await expect(
      t.query(api.queries.sessions, {
        paginationOpts: options,
        scope: "s",
        subjectRef: "",
      }),
    ).rejects.toEqual(code("EMPTY_STRING"));
    await expect(
      t.query(api.queries.sessions, {
        paginationOpts: { cursor: FIRST_CURSOR, numItems: 0 },
        scope: "s",
      }),
    ).rejects.toEqual(code("INVALID_COUNT"));
    await expect(
      t.query(api.queries.sessions, {
        paginationOpts: options,
        range: { from: Number.NaN },
        scope: "s",
      }),
    ).rejects.toEqual(code("INVALID_TIMESTAMP"));
    await expect(
      t.query(api.queries.sessions, {
        paginationOpts: { cursor: "x", numItems: 1 },
        scope: "s",
      }),
    ).rejects.toEqual(
      expect.objectContaining({
        data: {
          code: "INVALID_CURSOR",
          message: "cursor is not a value returned by sessions",
        },
      }),
    );
  });
});
