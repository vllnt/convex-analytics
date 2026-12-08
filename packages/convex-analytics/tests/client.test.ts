/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { AnalyticsClient } from "../src/client/index.js";
import { api, internal } from "../src/component/_generated/api.js";
import { trackPageview, webDimensions } from "../src/web/index.js";

import { FIRST_CURSOR, initConvexTest } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

/**
 * The client passes `component.mutations.X` refs through. In convex-test the
 * analytics component is the test root, so the component's own generated `api`
 * serves as the `component` object whose refs resolve at the root.
 */
function makeClient<
  TProps extends Record<string, boolean | null | number | string>,
>(
  config: ConstructorParameters<typeof AnalyticsClient>[1] = {},
): AnalyticsClient<TProps> {
  return new AnalyticsClient<TProps>(api, config);
}

describe("AnalyticsClient", () => {
  it("applies configured scope, dimensions, and granularities on track", async () => {
    const t = initConvexTest();
    const analytics = makeClient<{ plan: string }>({
      dimensions: ["plan"],
      granularities: ["hour", "day"],
      scope: "tenant-a",
    });

    const result = await t.run(async (ctx) =>
      analytics.track(ctx, "signup", {
        props: { plan: "pro" },
        subjectRef: "u1",
        ts: D(1),
      }),
    );
    expect(result).toBe("tracked");

    const total = await t.run(async (ctx) => {
      const metric = await analytics.metric(ctx, "signup");
      return metric.count;
    });
    expect(total).toBe(1);

    const top = await t.run(async (ctx) => {
      const top2 = await analytics.top(ctx, "signup", "plan");
      return top2.rows;
    });
    expect(top).toEqual([{ count: 1, value: "pro" }]);

    const other = await t.run(async (ctx) => {
      const metric = await analytics.metric(ctx, "signup", {
        scope: "tenant-b",
      });
      return metric.count;
    });
    expect(other).toBe(0);
  });

  it("defaults scope to 'default' and granularities to [day]", async () => {
    const t = initConvexTest();
    const analytics = makeClient();
    await t.run(async (ctx) => analytics.track(ctx, "e", { ts: D(1) }));
    const ts = await t.run(async (ctx) =>
      analytics.timeseries(ctx, "e", { granularity: "day", range: {} }),
    );
    expect(ts.points).toHaveLength(1);
  });

  it("track honors a per-call scope override and a sampleRate from config", async () => {
    const t = initConvexTest();
    const analytics = makeClient({ sampleRate: 1 });
    const r = await t.run(async (ctx) =>
      analytics.track(ctx, "e", { scope: "x", ts: D(1) }),
    );
    expect(r).toBe("tracked");
    expect(
      await t.run(async (ctx) => {
        const metric = await analytics.metric(ctx, "e", { scope: "x" });
        return metric.count;
      }),
    ).toBe(1);
  });

  it("metric supports range + where", async () => {
    const t = initConvexTest();
    const analytics = makeClient<{ plan: string }>({ dimensions: ["plan"] });
    await t.run(async (ctx) => {
      await analytics.track(ctx, "e", { props: { plan: "pro" }, ts: D(1) });
      await analytics.track(ctx, "e", { props: { plan: "free" }, ts: D(5) });
    });
    expect(
      await t.run(async (ctx) =>
        analytics.metric(ctx, "e", { range: { from: D(1), to: D(2) } }),
      ),
    ).toEqual({ count: 1, truncated: false });
    expect(
      await t.run(async (ctx) => {
        const metric = await analytics.metric(ctx, "e", {
          where: { dim: "plan", val: "pro" },
        });
        return metric.count;
      }),
    ).toBe(1);
  });

  it("exposes timeseries/uniques/funnel/retention/list verbs", async () => {
    const t = initConvexTest();
    const analytics = makeClient();
    await t.run(async (ctx) => {
      await analytics.track(ctx, "visit", { subjectRef: "u1", ts: D(1) });
      await analytics.track(ctx, "buy", { subjectRef: "u1", ts: D(2) });
    });

    const ts = await t.run(async (ctx) =>
      analytics.timeseries(ctx, "visit", { granularity: "day", range: {} }),
    );
    expect(ts).toEqual({
      points: [{ bucket: Date.UTC(2026, 0, 1), count: 1 }],
      truncated: false,
    });

    const u = await t.run(async (ctx) =>
      analytics.uniques(ctx, {
        granularity: "day",
        range: { from: D(1), to: D(3) },
      }),
    );
    expect(u.mau).toBe(1);
    expect(u.truncated).toBe(false);

    const f = await t.run(async (ctx) =>
      analytics.funnel(ctx, ["visit", "buy"], {
        range: { from: D(1), to: D(3) },
      }),
    );
    expect(f.steps[1]?.count).toBe(1);
    expect(f.truncated).toBe(false);

    const r = await t.run(async (ctx) =>
      analytics.retention(ctx, {
        cohortRange: { from: D(1), to: D(3) },
        periods: 2,
      }),
    );
    expect(r.cohorts.length).toBeGreaterThanOrEqual(1);
    expect(r.truncated).toBe(false);

    const page = await t.run(async (ctx) =>
      analytics.list(ctx, "visit", { cursor: FIRST_CURSOR, numItems: 10 }),
    );
    expect(page.page).toHaveLength(1);
  });

  it("exposes the distribution verb", async () => {
    const t = initConvexTest();
    const analytics = makeClient<{ tries: number }>();
    await t.run(async (ctx) => {
      await analytics.track(ctx, "attempt", { props: { tries: 1 }, ts: D(1) });
      await analytics.track(ctx, "attempt", { props: { tries: 9 }, ts: D(2) });
    });
    const d = await t.run(async (ctx) =>
      analytics.distribution(ctx, "attempt", "tries", { buckets: [5, 10] }),
    );
    expect(d.count).toBe(2);
    expect(d.sum).toBe(10);
    expect(d.bins).toEqual([
      { count: 1, upper: 5 },
      { count: 1, upper: 10 },
    ]);
  });

  it("configure persists config from explicit opts and from constructor defaults", async () => {
    const t = initConvexTest();
    const analytics = makeClient({
      retentionDays: 45,
      sampleRate: 0.5,
      sessionIdleMs: 2000,
    });
    await t.run(async (ctx) => analytics.configure(ctx));
    expect(
      await t.query(api.queries.configGet, {
        key: "retentionDays",
        scope: "default",
      }),
    ).toBe("45");
    expect(
      await t.query(api.queries.configGet, {
        key: "sampleRate",
        scope: "default",
      }),
    ).toBe("0.5");

    expect(
      await t.query(api.queries.configGet, {
        key: "sessionIdleMs",
        scope: "default",
      }),
    ).toBe("2000");

    await t.run(async (ctx) =>
      analytics.configure(ctx, { retentionDays: 10, scope: "other" }),
    );
    expect(
      await t.query(api.queries.configGet, {
        key: "retentionDays",
        scope: "other",
      }),
    ).toBe("10");
  });

  it("does not apply constructor retentionDays to prune until configure runs", async () => {
    const t = initConvexTest();
    const analytics = makeClient({ retentionDays: 1 });
    await t.run(async (ctx) =>
      analytics.track(ctx, "e", { ts: Date.now() - 2 * 86_400_000 }),
    );
    expect(
      await t.mutation(internal.internal_mutations.prune, { scope: "default" }),
    ).toEqual({ deleted: 0 });
    await t.run(async (ctx) => analytics.configure(ctx));
    expect(
      await t.mutation(internal.internal_mutations.prune, { scope: "default" }),
    ).toEqual({ deleted: 1 });
  });

  it("sends a configured sampleRate below 1 on every track", async () => {
    const t = initConvexTest();
    const analytics = makeClient({ sampleRate: 0 });
    expect(
      await t.run(async (ctx) => analytics.track(ctx, "e", { ts: D(1) })),
    ).toBe("dropped");
    expect(
      await t.run(async (ctx) => {
        const metric = await analytics.metric(ctx, "e");
        return metric.count;
      }),
    ).toBe(0);
  });

  it("rolls up a pageview end to end with trackPageview and webDimensions", async () => {
    const t = initConvexTest();
    const analytics = makeClient({ dimensions: [...webDimensions] });
    const result = await t.run(async (ctx) =>
      trackPageview(analytics, ctx, {
        headers: { "CF-IPCountry": "FR", "X-Vercel-IP-City": "Paris" },
        path: "/pricing",
        ts: D(1),
        ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148",
      }),
    );
    expect(result).toBe("tracked");
    expect(
      await t.run(async (ctx) => {
        const top = await analytics.top(ctx, "page_view", "device");
        return top.rows;
      }),
    ).toEqual([{ count: 1, value: "mobile" }]);
    expect(
      await t.run(async (ctx) => {
        const top = await analytics.top(ctx, "page_view", "country");
        return top.rows;
      }),
    ).toEqual([{ count: 1, value: "FR" }]);
    // city is stored on the event but is not a web dimension, so it has no rollup.
    expect(
      await t.run(async (ctx) => {
        const top = await analytics.top(ctx, "page_view", "city");
        return top.rows;
      }),
    ).toEqual([]);
  });
});
