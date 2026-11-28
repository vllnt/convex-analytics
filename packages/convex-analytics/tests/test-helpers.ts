/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import aggregateTest from "@convex-dev/aggregate/test";
import shardedCounterTest from "@convex-dev/sharded-counter/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import schema from "../src/component/schema.js";

const modules = import.meta.glob("../src/component/**/*.ts");

/**
 * Create a convex-test instance with the analytics component as the root and
 * its child components (aggregate / shardedCounter / rateLimiter) registered so
 * `track`'s cross-component calls resolve end-to-end.
 *
 * The component schema is the test root, so children resolve at root-relative
 * paths (`aggregate`, `shardedCounter`, `rateLimiter`).
 */
export function initConvexTest(): TestConvex<typeof schema> {
  const t = convexTest(schema, modules);
  t.registerComponent("aggregate", aggregateTest.schema, aggregateTest.modules);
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
