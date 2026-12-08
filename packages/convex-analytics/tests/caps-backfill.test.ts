/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api, internal } from "../src/component/_generated/api.js";

import {
  initConvexTest,
  insertEvents,
  insertRollups,
  range,
} from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);
const HOUR = 60 * 60 * 1000;
const ROWS_ERROR =
  "backfill would read or write too many rollup rows for one mutation; existing rollups were preserved";

// Convex's per-function limits are on, so a cap above them fails here as it would in production.
describe("documented backfill caps", () => {
  it("backfill over Convex's read limit throws the documented error and keeps rollups", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await t.mutation(api.mutations.track, {
      dimensions: ["plan"],
      granularities: ["day"],
      name: "big",
      props: { plan: "pro" },
      scope: "s",
      ts: D(1),
    });
    await insertEvents(t, { count: 32_000, name: "big", start: D(2) });
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        dimensions: ["plan"],
        granularities: ["day"],
        name: "big",
        scope: "s",
      }),
    ).rejects.toThrow(
      "backfill requires at most 30000 retained events; existing rollups were preserved",
    );
    const top = await t.query(api.queries.top, {
      dimension: "plan",
      name: "big",
      scope: "s",
    });
    expect(top.rows).toEqual([{ count: 1, value: "pro" }]);
    const metric = await t.query(api.queries.metric, {
      name: "big",
      range: {},
      scope: "s",
    });
    expect(metric.count).toBe(1);
  }, 300_000);

  it("backfill of 30,000 events stays inside Convex's limits", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, { count: 30_000, name: "big", start: D(1) });
    expect(
      await t.mutation(internal.internal_mutations.backfill, {
        dimensions: [],
        granularities: ["day"],
        name: "big",
        scope: "s",
      }),
    ).toEqual({ events: 30_000, rows: 1 });
  }, 300_000);

  it("throws the documented error instead of deleting more old rollup rows than Convex allows", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, { count: 10, name: "big", start: D(1) });
    await insertRollups(
      t,
      { count: 16_000, name: "big", start: Date.UTC(1970, 0, 1) },
      () => [{ count: 1, dim: "", val: "" }],
    );
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        dimensions: [],
        granularities: ["day"],
        name: "big",
        scope: "s",
      }),
    ).rejects.toThrow(ROWS_ERROR);
  }, 300_000);

  it("throws the documented error instead of inserting more new rollup rows than Convex allows", async () => {
    const t = initConvexTest({ transactionLimits: true });
    // One event per hour: 16,001 distinct hour buckets to write.
    for (const [from, to] of [
      [0, 8000],
      [8000, 16_001],
    ] as const) {
      await t.run(async (ctx) => {
        for (const index of range(from, to)) {
          await ctx.db.insert("events", {
            name: "big",
            props: {},
            scope: "s",
            seq: 0,
            ts: D(1) + index * HOUR,
          });
        }
      });
    }
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        dimensions: [],
        granularities: ["hour"],
        name: "big",
        scope: "s",
      }),
    ).rejects.toThrow(ROWS_ERROR);
  }, 300_000);

  it("throws the documented error when events plus old rollup rows pass the read limit", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, { count: 30_000, name: "big", start: D(1) });
    await insertRollups(
      t,
      { count: 2001, name: "big", start: Date.UTC(1970, 0, 1) },
      () => [{ count: 1, dim: "", val: "" }],
    );
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        dimensions: [],
        granularities: ["day"],
        name: "big",
        scope: "s",
      }),
    ).rejects.toThrow(ROWS_ERROR);
  }, 300_000);
});
