/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api, internal } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("documented backfill cap", () => {
  it("backfill above 50,000 retained events throws the documented error and keeps rollups", async () => {
    const t = initConvexTest();
    await t.mutation(api.mutations.track, {
      scope: "s", name: "big", props: { plan: "pro" }, ts: D(1),
      dimensions: ["plan"], granularities: ["day"],
    });
    await insertEvents(t, "big", 50000, D(2));
    await expect(
      t.mutation(internal.internal_mutations.backfill, {
        scope: "s", name: "big", dimensions: ["plan"], granularities: ["day"],
      }),
    ).rejects.toThrow(
      "backfill requires at most 50000 retained events; existing rollups were preserved",
    );
    expect((await t.query(api.queries.top, { scope: "s", name: "big", dimension: "plan" })).rows)
      .toEqual([{ value: "pro", count: 1 }]);
    expect((await t.query(api.queries.metric, { scope: "s", name: "big", range: {} })).count).toBe(1);
  }, 300000);
});
