/// <reference types="vite/client" />
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import shardedCounterTest from "@convex-dev/sharded-counter/test";
import { convexTest, type TestConvex } from "convex-test";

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
  const t = convexTest({
    modules,
    schema,
    transactionLimits: options.transactionLimits ?? false,
  });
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

/** `value`, or a thrown error when the value is absent, so the test fails at the missing row. */
export function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected a value, got undefined");
  return value;
}

/** Convex pagination's cursor for the first page. */
// eslint-disable-next-line unicorn/no-null -- Convex paginationOpts takes cursor: null for the first page
export const FIRST_CURSOR = null;

/**
 * Read every page in order, from the first: `read(cursor)` fetches one page.
 */
export async function allPages<
  TPage extends { continueCursor: string; isDone: boolean },
>(read: (cursor: null | string) => Promise<TPage>): Promise<TPage[]> {
  const from = async (
    cursor: null | string,
    pages: TPage[],
  ): Promise<TPage[]> => {
    const page = await read(cursor);
    return page.isDone
      ? [...pages, page]
      : from(page.continueCursor, [...pages, page]);
  };
  return from(FIRST_CURSOR, []);
}

/** The integers from `from` up to, not including, `to`. */
export function range(from: number, to: number): number[] {
  return Array.from(
    { length: Math.max(to - from, 0) },
    (_, index) => from + index,
  );
}

/** Run `step` on each item in order, each after the one before has finished. */
export async function inSequence<T>(
  items: readonly T[],
  step: (item: T) => Promise<unknown>,
): Promise<void> {
  await items.reduce<Promise<unknown>>(async (previous, item) => {
    await previous;
    return step(item);
  }, Promise.resolve());
}

/** The rows an insert helper writes: `count` rows of event `name` from `start`. */
type InsertRange = { count: number; name: string; start: number };

/** The first index of each chunk of `size` in `[0, count)`. */
function chunkStarts(count: number, size: number): number[] {
  return range(0, Math.ceil(count / size)).map((chunk) => chunk * size);
}

/**
 * Insert `count` raw `events` rows in scope `"s"` directly (no rollups), oldest
 * first, one ms apart from `start`. Used by the cap tests to fill a table fast.
 */
export async function insertEvents(
  t: TestConvex<typeof schema>,
  { count, name, start }: InsertRange,
  row: (index: number) => {
    props?: Record<string, number>;
    subjectRef?: string;
  } = () => ({}),
): Promise<void> {
  const CHUNK = 5000;
  await inSequence(chunkStarts(count, CHUNK), async (from) =>
    t.run(async (ctx) =>
      inSequence(range(from, Math.min(from + CHUNK, count)), async (index) =>
        ctx.db.insert("events", {
          name,
          props: {},
          scope: "s",
          seq: 0,
          ts: start + index,
          ...row(index),
        }),
      ),
    ),
  );
}

/**
 * Insert `count` `day` rollup rows of event `name` in scope `"s"` directly, one per day bucket
 * from `start`, oldest first. `rows(i, bucket)` gives the `(dim, val, count)` rows of bucket `i`.
 */
export async function insertRollups(
  t: TestConvex<typeof schema>,
  { count, name, start }: InsertRange,
  rows: (index: number) => { count: number; dim: string; val: string }[],
): Promise<void> {
  const CHUNK = 2500;
  const DAY = 24 * 60 * 60 * 1000;
  await inSequence(chunkStarts(count, CHUNK), async (from) =>
    t.run(async (ctx) =>
      inSequence(
        range(from, Math.min(from + CHUNK, count)).flatMap((index) =>
          rows(index).map((row) => ({ index, row })),
        ),
        async ({ index, row }) =>
          ctx.db.insert("rollups", {
            bucket: start + index * DAY,
            granularity: "day",
            name,
            scope: "s",
            ...row,
          }),
      ),
    ),
  );
}
