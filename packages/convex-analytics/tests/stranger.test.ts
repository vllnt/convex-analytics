/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { AnalyticsClient } from "../src/client/index.js";
import { api } from "../src/component/_generated/api.js";

import { initConvexTest } from "./test-helpers.js";

/**
 * The stranger test: two genuinely-different domains (a game backend and a SaaS
 * backend) drive the SAME component through `AnalyticsClient` with only config
 * differing — no domain assumption lives in the component. Also proves scope
 * isolation: each domain's `scope` partition never sees the other's events.
 */

const D = (day: number, hour = 10, min = 0) =>
  Date.UTC(2026, 0, day, hour, min, 0);

describe("stranger test — a game backend (anthm-fr-shaped)", () => {
  type GameProps = { attempts: number; difficulty: string; puzzleId: string };

  it("tracks rounds, a per-attempt distribution, a minute live window, and idempotent outcomes", async () => {
    const t = initConvexTest();
    const game = new AnalyticsClient<GameProps>(api, {
      dimensions: ["puzzleId", "difficulty"],
      granularities: ["minute", "day"],
      scope: "game",
    });

    await t.run(async (ctx) => {
      await game.track(ctx, "round_played", {
        props: { attempts: 2, difficulty: "hard", puzzleId: "2026-06-15" },
        subjectRef: "p1",
        ts: D(15, 10, 0),
      });
      await game.track(ctx, "round_played", {
        props: { attempts: 1, difficulty: "easy", puzzleId: "2026-06-15" },
        subjectRef: "p2",
        ts: D(15, 10, 0),
      });
      await game.track(ctx, "round_played", {
        props: { attempts: 5, difficulty: "hard", puzzleId: "2026-06-15" },
        subjectRef: "p3",
        ts: D(15, 10, 1),
      });
    });

    // Histogram over a numeric measure (attempts 1..3 + overflow).
    const distribution = await t.run(async (ctx) =>
      game.distribution(ctx, "round_played", "attempts", {
        buckets: [1, 2, 3],
      }),
    );
    expect(distribution.bins).toEqual([
      { count: 1, upper: 1 },
      { count: 1, upper: 2 },
      { count: 0, upper: 3 },
    ]);
    expect(distribution.overflow).toBe(1); // attempts=5
    expect(distribution.count).toBe(3);
    expect(distribution.sum).toBe(8);

    // The daily puzzle is a host dimension value — never a component-owned id.
    const byPuzzle = await t.run(async (ctx) => {
      const top = await game.top(ctx, "round_played", "puzzleId");
      return top.rows;
    });
    expect(byPuzzle).toEqual([{ count: 3, value: "2026-06-15" }]);

    // Minute-resolution live window.
    const live = await t.run(async (ctx) =>
      game.timeseries(ctx, "round_played", {
        granularity: "minute",
        range: { from: D(15, 10, 0), to: D(15, 10, 5) },
      }),
    );
    expect(live).toEqual({
      points: [
        { bucket: D(15, 10, 0), count: 2 },
        { bucket: D(15, 10, 1), count: 1 },
      ],
      truncated: false,
    });

    // Once-per-outcome: a refreshed/retried solve counts once.
    const first = await t.run(async (ctx) =>
      game.track(ctx, "solved", {
        dedupeKey: "2026-06-15:p1",
        subjectRef: "p1",
        ts: D(15),
      }),
    );
    const retry = await t.run(async (ctx) =>
      game.track(ctx, "solved", {
        dedupeKey: "2026-06-15:p1",
        subjectRef: "p1",
        ts: D(15),
      }),
    );
    expect(first).toBe("tracked");
    expect(retry).toBe("duplicate");
    expect(
      await t.run(async (ctx) => {
        const metric = await game.metric(ctx, "solved");
        return metric.count;
      }),
    ).toBe(1);
  });
});

describe("stranger test — a SaaS backend (vllnt-shaped)", () => {
  type SaasProps = { plan: string; revenue: number; source: string };

  it("tracks signups, breaks down by plan, and distributes a revenue measure", async () => {
    const t = initConvexTest();
    const saas = new AnalyticsClient<SaasProps>(api, {
      dimensions: ["plan", "source"],
      granularities: ["day"],
      scope: "saas",
    });

    await t.run(async (ctx) => {
      await saas.track(ctx, "signup", {
        props: { plan: "pro", revenue: 100, source: "ads" },
        subjectRef: "acct1",
        ts: D(1),
      });
      await saas.track(ctx, "signup", {
        props: { plan: "free", revenue: 0, source: "organic" },
        subjectRef: "acct2",
        ts: D(1),
      });
    });

    expect(
      await t.run(async (ctx) => {
        const metric = await saas.metric(ctx, "signup");
        return metric.count;
      }),
    ).toBe(2);

    const byPlan = await t.run(async (ctx) => {
      const top = await saas.top(ctx, "signup", "plan");
      return top.rows;
    });
    expect(byPlan).toHaveLength(2);
    expect(byPlan.map((r) => r.value).sort()).toEqual(["free", "pro"]);

    const revenue = await t.run(async (ctx) =>
      saas.distribution(ctx, "signup", "revenue", { buckets: [50, 200] }),
    );
    expect(revenue.bins).toEqual([
      { count: 1, upper: 50 }, // revenue 0
      { count: 1, upper: 200 }, // revenue 100
    ]);
    expect(revenue.sum).toBe(100);
  });
});

describe("stranger test — scope isolation across domains", () => {
  it("one domain's scope never sees another domain's events", async () => {
    const t = initConvexTest();
    const game = new AnalyticsClient(api, { scope: "game" });
    const saas = new AnalyticsClient(api, { scope: "saas" });

    await t.run(async (ctx) => {
      await game.track(ctx, "round_played", { subjectRef: "p1", ts: D(1) });
      await saas.track(ctx, "signup", { subjectRef: "acct1", ts: D(1) });
    });

    expect(
      await t.run(async (ctx) => {
        const metric = await game.metric(ctx, "round_played");
        return metric.count;
      }),
    ).toBe(1);
    expect(
      await t.run(async (ctx) => {
        const metric = await game.metric(ctx, "signup");
        return metric.count;
      }),
    ).toBe(0);
    expect(
      await t.run(async (ctx) => {
        const metric = await saas.metric(ctx, "signup");
        return metric.count;
      }),
    ).toBe(1);
    expect(
      await t.run(async (ctx) => {
        const metric = await saas.metric(ctx, "round_played");
        return metric.count;
      }),
    ).toBe(0);
  });
});
