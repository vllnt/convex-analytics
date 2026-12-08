/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { allPages, initConvexTest, range } from "./test-helpers.js";

const START = Date.UTC(2026, 0, 1);

describe("documented page cap: list", () => {
  it("clamps numItems to 1,000 and pages through every event once", async () => {
    const t = initConvexTest();
    // 2,500 events, three per `ts`: page 1 ends on a `ts` group edge, page 2 inside one.
    await t.run(async (ctx) => {
      for (const index of range(0, 2500)) {
        await ctx.db.insert("events", {
          name: "e",
          props: {},
          scope: "s",
          seq: 0,
          ts: START + Math.floor(index / 3),
        });
      }
    });
    const pages = await allPages(async (cursor) =>
      t.query(api.queries.list, {
        name: "e",
        paginationOpts: { cursor, numItems: 5000 },
        scope: "s",
      }),
    );
    const sizes = pages.map((page) => page.page.length);
    const ids = pages.flatMap((page) => page.page.map((e) => e._id));
    expect(sizes).toEqual([1000, 1000, 500]);
    expect(new Set(ids).size).toBe(2500);
  }, 300_000);
});
