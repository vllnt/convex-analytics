/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api, internal } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents, insertRollups } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);
const HOUR = 60 * 60 * 1000;
const ROWS_ERROR =
  "backfill would read or write too many rollup rows for one mutation; existing rollups were preserved";

// Convex's per-function limits are on, so a cap above them fails here as it would in production.
describe("documented backfill caps", () => {
  it("backfill over Convex's read limit throws the documented error and keeps rollups", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await t.mutation(api.mutations.track, {
      scope: "s", name: "big", props: { plan: "pro" }, ts: D(1),
      dimensions: ["plan"], granularities: ["day"],
    });
    await insertEvents(t, "big", 32000, D(2));
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: ["plan"], granularities: ["day"],
      }),
    ).rejects.toThrow(
      "backfill requires at most 30000 retained events; existing rollups were preserved",
    );
    expect((await t.query(api.queries.top, { scope: "s", name: "big", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 1 }]);
    expect((await t.query(api.queries.metric, { scope: "s", name: "big", range: {} })).count).toBe(1);
  }, 300000);

  it("backfill of 30,000 events stays inside Convex's limits", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, "big", 30000, D(1));
    expect(
      await t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: [], granularities: ["day"],
      }),
    ).toEqual({ events: 30000, rows: 1 });
  }, 300000);

  it("throws the documented error instead of deleting more old rollup rows than Convex allows", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, "big", 10, D(1));
    await insertRollups(t, "big", 16000, Date.UTC(1970, 0, 1), () => [{ dim: "", val: "", count: 1 }]);
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: [], granularities: ["day"],
      }),
    ).rejects.toThrow(ROWS_ERROR);
  }, 300000);

  it("throws the documented error instead of inserting more new rollup rows than Convex allows", async () => {
    const t = initConvexTest({ transactionLimits: true });
    // One event per hour: 16,001 distinct hour buckets to write.
    for (const [from, to] of [[0, 8000], [8000, 16001]] as const) {
      await t.run(async (ctx) => {
        for (let i = from; i < to; i++) {
          await ctx.db.insert("events", { scope: "s", name: "big", props: {}, ts: D(1) + i * HOUR, seq: 0 });
        }
      });
    }
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: [], granularities: ["hour"],
      }),
    ).rejects.toThrow(ROWS_ERROR);
  }, 300000);

  it("throws the documented error when events plus old rollup rows pass the read limit", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, "big", 30000, D(1));
    await insertRollups(t, "big", 2001, Date.UTC(1970, 0, 1), () => [{ dim: "", val: "", count: 1 }]);
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: [], granularities: ["day"],
      }),
    ).rejects.toThrow(ROWS_ERROR);
  }, 300000);
});
