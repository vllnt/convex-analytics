/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest } from "./test-helpers.js";

const START = Date.UTC(2026, 0, 1);

describe("documented page cap: list", () => {
  it("clamps numItems to 1,000 and pages through every event once", async () => {
    const t = initConvexTest();
    // 2,500 events, three per `ts`, so page boundaries fall inside a group of equal `ts`.
    await t.run(async (ctx) => {
      for (let i = 0; i < 2500; i++) {
        await ctx.db.insert("events", {
          scope: "s", name: "e", props: {}, ts: START + Math.floor(i / 3), seq: 0,
        });
      }
    });
    const ids: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    let isDone = false;
    while (!isDone) {
      const page: Awaited<ReturnType<typeof t.query<typeof api.queries.list>>> = await t.query(
        api.queries.list,
        { scope: "s", name: "e", paginationOpts: { numItems: 5000, cursor } },
      );
      sizes.push(page.page.length);
      ids.push(...page.page.map((e) => e._id));
      cursor = page.continueCursor;
      isDone = page.isDone;
    }
    expect(sizes).toEqual([1000, 1000, 500]);
    expect(new Set(ids).size).toBe(2500);
  }, 300000);
});
