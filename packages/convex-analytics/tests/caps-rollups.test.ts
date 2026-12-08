/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { initConvexTest, insertRollups } from "./test-helpers.js";

const START = Date.UTC(2000, 0, 1);
const DAY = 24 * 60 * 60 * 1000;
/** One total row and one `plan = pro` row per day bucket, each counting `n`. */
const proDay = (n: number) => () => [
  { count: n, dim: "", val: "" },
  { count: n, dim: "plan", val: "pro" },
];

describe("documented read cap: 10,000 rollup rows for metric and top", () => {
  it("metric (where-filtered and ranged) sums at most 10,000 rows, oldest first", async () => {
    const t = initConvexTest();
    await insertRollups(
      t,
      { count: 10_000, name: "e", start: START },
      proDay(1),
    );
    const where = { dim: "plan", val: "pro" };
    const range = { from: START };
    // At the cap: every row is summed and nothing is flagged.
    expect(
      await t.query(api.queries.metric, { name: "e", scope: "s", where }),
    ).toEqual({ count: 10_000, truncated: false });
    expect(
      await t.query(api.queries.metric, { name: "e", range, scope: "s" }),
    ).toEqual({ count: 10_000, truncated: false });
    // One newer bucket counting 5: the cap leaves it out and says so.
    await insertRollups(
      t,
      { count: 1, name: "e", start: START + 10_000 * DAY },
      proDay(5),
    );
    expect(
      await t.query(api.queries.metric, { name: "e", scope: "s", where }),
    ).toEqual({ count: 10_000, truncated: true });
    expect(
      await t.query(api.queries.metric, { name: "e", range, scope: "s" }),
    ).toEqual({ count: 10_000, truncated: true });
    // The lifetime counter path never reads rollups and is never cut short.
    expect(
      await t.query(api.queries.metric, { name: "e", scope: "s" }),
    ).toEqual({ count: 0, truncated: false });
  }, 300_000);

  it("top without a range reads only the dimension's rows, at most 10,000", async () => {
    const t = initConvexTest();
    // 10,000 `plan` rows plus 10,000 total rows that the dimension index skips.
    await insertRollups(
      t,
      { count: 10_000, name: "e", start: START },
      proDay(1),
    );
    expect(
      await t.query(api.queries.top, {
        dimension: "plan",
        name: "e",
        scope: "s",
      }),
    ).toEqual({ rows: [{ count: 10_000, value: "pro" }], truncated: false });
    await insertRollups(
      t,
      { count: 1, name: "e", start: START + 10_000 * DAY },
      proDay(5),
    );
    expect(
      await t.query(api.queries.top, {
        dimension: "plan",
        name: "e",
        scope: "s",
      }),
    ).toEqual({ rows: [{ count: 10_000, value: "pro" }], truncated: true });
  }, 300_000);

  it("top with a range reads at most 10,000 rows of the buckets in range, oldest first", async () => {
    const t = initConvexTest();
    await insertRollups(t, { count: 5001, name: "e", start: START }, proDay(1));
    // 5,000 buckets x 2 rows: at the cap.
    const atCap = { from: START, to: START + 4999 * DAY };
    expect(
      await t.query(api.queries.top, {
        dimension: "plan",
        name: "e",
        range: atCap,
        scope: "s",
      }),
    ).toEqual({ rows: [{ count: 5000, value: "pro" }], truncated: false });
    // 5,001 buckets x 2 rows: the newest bucket is left out.
    const over = { from: START, to: START + 5000 * DAY };
    expect(
      await t.query(api.queries.top, {
        dimension: "plan",
        name: "e",
        range: over,
        scope: "s",
      }),
    ).toEqual({ rows: [{ count: 5000, value: "pro" }], truncated: true });
  }, 300_000);
});
