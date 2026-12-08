/// <reference types="vite/client" />
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import shardedCounterTest from "@convex-dev/sharded-counter/test";
import type { GenericSchema, SchemaDefinition } from "convex/server";
import type { TestConvex } from "convex-test";

import schema from "./component/schema.js";

const modules = import.meta.glob("./component/**/*.ts");

/**
 * Register the convex-analytics component (and its child components) with a
 * convex-test instance. Child components are registered under nested paths
 * (`<name>/shardedCounter`, `<name>/rateLimiter`) so that `track`'s sharded-counter and
 * rate-limiter calls resolve end-to-end.
 *
 * @example
 * ```ts
 * import analyticsTest from "@vllnt/convex-analytics/test";
 * import { convexTest } from "convex-test";
 *
 * const t = convexTest(hostSchema, hostModules);
 * analyticsTest.register(t);
 * ```
 */
export function register(
  t: TestConvex<SchemaDefinition<GenericSchema, boolean>>,
  name = "analytics",
): void {
  t.registerComponent(name, schema, modules);
  t.registerComponent(
    `${name}/shardedCounter`,
    shardedCounterTest.schema,
    shardedCounterTest.modules,
  );
  t.registerComponent(
    `${name}/rateLimiter`,
    rateLimiterTest.schema,
    rateLimiterTest.modules,
  );
}

/** `register`, plus the component `schema` and `modules` for calling `t.registerComponent` yourself. */
// eslint-disable-next-line perfectionist/sort-objects -- published ./test default export; its key order (Object.keys) stays as on main
export default { register, schema, modules };
