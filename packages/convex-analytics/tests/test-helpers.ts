/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import shardedCounterTest from "@convex-dev/sharded-counter/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import schema from "../src/component/schema.js";

const modules = import.meta.glob("../src/component/**/*.ts");

/**
 * Create a convex-test instance with the analytics component as the root and
 * its child components (shardedCounter / rateLimiter) registered so
 * `track`'s cross-component calls resolve end-to-end.
 *
 * The component schema is the test root, so children resolve at root-relative
 * paths (`shardedCounter`, `rateLimiter`).
 *
 * Pass `{ transactionLimits: true }` to enforce Convex's per-function limits (documents read,
 * documents written, bytes), so a cap test fails when a call would break them in production.
 */
export function initConvexTest(
  options: { transactionLimits?: boolean } = {},
): TestConvex<typeof schema> {
  const t = convexTest({ schema, modules, transactionLimits: options.transactionLimits ?? false });
  t.registerComponent(
    "shardedCounter",
    shardedCounterTest.schema,
    shardedCounterTest.modules,
  );
  t.registerComponent(
    "rateLimiter",
    rateLimiterTest.schema,
    rateLimiterTest.modules,
  );
  return t;
}

/**
 * Insert `count` raw `events` rows in scope `"s"` directly (no rollups), oldest
 * first, one ms apart from `start`. Used by the cap tests to fill a table fast.
 */
export async function insertEvents(
  t: TestConvex<typeof schema>,
  name: string,
  count: number,
  start: number,
  row: (i: number) => { subjectRef?: string; props?: Record<string, number> } = () => ({}),
): Promise<void> {
  const CHUNK = 5000;
  for (let from = 0; from < count; from += CHUNK) {
    await t.run(async (ctx) => {
      for (let i = from; i < Math.min(from + CHUNK, count); i++) {
        await ctx.db.insert("events", {
          scope: "s", name, props: {}, ts: start + i, seq: 0, ...row(i),
        });
      }
    });
  }
}

/**
 * Insert `count` `day` rollup rows of event `name` in scope `"s"` directly, one per day bucket
 * from `start`, oldest first. `rows(i, bucket)` gives the `(dim, val, count)` rows of bucket `i`.
 */
export async function insertRollups(
  t: TestConvex<typeof schema>,
  name: string,
  count: number,
  start: number,
  rows: (i: number) => Array<{ dim: string; val: string; count: number }>,
): Promise<void> {
  const CHUNK = 2500;
  const DAY = 24 * 60 * 60 * 1000;
  for (let from = 0; from < count; from += CHUNK) {
    await t.run(async (ctx) => {
      for (let i = from; i < Math.min(from + CHUNK, count); i++) {
        for (const row of rows(i)) {
          await ctx.db.insert("rollups", {
            scope: "s", name, granularity: "day", bucket: start + i * DAY, ...row,
          });
        }
      }
    });
  }
}
