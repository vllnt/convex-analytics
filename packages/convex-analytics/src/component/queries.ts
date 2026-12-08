import { ShardedCounter } from "@convex-dev/sharded-counter";
import { v } from "convex/values";

import type { Granularity, Scalar } from "../shared.js";
import { bucketSize, bucketStart, tupleKey, valueKey } from "../shared.js";

import { components } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { query } from "./_generated/server.js";
import {
  assertCount,
  assertNonEmpty,
  assertRange,
  distributionView,
  eventPage,
  funnelView,
  granularityValidator,
  invalidInput,
  metricView,
  rangeValidator,
  retentionView,
  sessionPage,
  sessionView,
  timeseriesView,
  topView,
  uniquesView,
  whereValidator,
} from "./validators.js";

const counter = new ShardedCounter(components.shardedCounter, {
  defaultShards: 16,
});

const TOTAL = "";

/** Most rollup rows one `metric` (rollup path) or `top` call reads. */
const ROLLUP_READ_CAP = 10_000;
/** Most subjects one `uniques` call reads. */
const UNIQUES_SUBJECT_CAP = 10_000;
/** Most events one `funnel` call reads per step. */
const FUNNEL_STEP_CAP = 10_000;
/**
 * Most events one `funnel` call reads in total, below Convex's 32,000-document read limit. Its
 * distinct step names share it in equal parts (each also reads the one extra event that sets `truncated`).
 */
const FUNNEL_READ_CAP = 30_000;
/** Most subjects one `retention` call reads. */
const RETENTION_SUBJECT_CAP = 10_000;
/** Most events one `distribution` call reads, below Convex's 32,000-document read limit. */
const DISTRIBUTION_EVENT_CAP = 30_000;
/** Largest `list` page; a larger `numItems` is clamped to it. */
const LIST_PAGE_CAP = 1000;

/**
 * Take at most `cap` rows of `query`, in its index order. Reads `cap + 1` so `truncated` is
 * `true` only when more rows exist, not when `cap` rows match.
 */
async function takeCapped<T extends object>(
  query: { take(n: number): Promise<T[]> },
  cap: number,
): Promise<{ rows: T[]; truncated: boolean }> {
  const rows = await query.take(cap + 1);
  return rows.length > cap
    ? { rows: rows.slice(0, cap), truncated: true }
    : { rows, truncated: false };
}

/** Inclusive, bucket-aligned index bounds for an optional range. */
function bucketBounds(
  range: undefined | { from?: number; to?: number },
  granularity: Granularity,
): { hi: number; lo: number } {
  return {
    hi: range?.to === undefined ? Infinity : bucketStart(range.to, granularity),
    lo:
      range?.from === undefined
        ? -Infinity
        : bucketStart(range.from, granularity),
  };
}

/** Rollup rows of one `(dim, val)` series with `bucket` inside the range, oldest bucket first. */
function seriesInRange(
  ctx: QueryCtx,
  series: {
    dim: string;
    granularity: Granularity;
    name: string;
    scope: string;
    value: string;
  },
  range: undefined | { from?: number; to?: number },
) {
  const { dim, granularity, name, scope, value } = series;
  const { hi, lo } = bucketBounds(range, granularity);
  return ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_dim_val_bucket", (q) =>
      q
        .eq("scope", scope)
        .eq("name", name)
        .eq("granularity", granularity)
        .eq("dim", dim)
        .eq("val", value)
        .gte("bucket", lo)
        .lte("bucket", hi),
    );
}

/** Every `day` rollup row of one dimension of `(scope, name)`. */
function dimensionRows(
  ctx: QueryCtx,
  key: { dimension: string; name: string; scope: string },
) {
  return ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_dim_val_bucket", (q) =>
      q
        .eq("scope", key.scope)
        .eq("name", key.name)
        .eq("granularity", "day")
        .eq("dim", key.dimension),
    );
}

/**
 * Rollup rows `top` reads. Without range bounds it reads only `dimension`'s rows; with a bound it
 * reads every dimension's rows of the buckets in range (oldest first) and `top` skips the others.
 */
function topRows(
  ctx: QueryCtx,
  args: {
    dimension: string;
    name: string;
    range?: { from?: number; to?: number };
    scope: string;
  },
) {
  const { dimension, name, range, scope } = args;
  if (range?.from === undefined && range?.to === undefined) {
    return dimensionRows(ctx, { dimension, name, scope });
  }
  const { hi, lo } = bucketBounds(range, "day");
  return ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_bucket_dim", (q) =>
      q
        .eq("scope", scope)
        .eq("name", name)
        .eq("granularity", "day")
        .gte("bucket", lo)
        .lte("bucket", hi),
    );
}

/**
 * Total event count over a range, optionally filtered by one dimension value. The rollup path
 * sums at most `ROLLUP_READ_CAP` `day` rows, oldest first, and sets `truncated` when more match.
 */
export const metric = query({
  args: {
    name: v.string(),
    range: v.optional(rangeValidator),
    scope: v.string(),
    where: v.optional(whereValidator),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("where.dim", args.where?.dim);
    assertRange(args.range);
    const dim = args.where ? args.where.dim : TOTAL;
    const value = args.where ? valueKey(args.where.val) : TOTAL;

    if (!args.range && !args.where) {
      return {
        count: await counter.count(ctx, tupleKey(args.scope, args.name)),
        truncated: false,
      };
    }

    const { rows, truncated } = await takeCapped(
      seriesInRange(
        ctx,
        { dim, granularity: "day", name: args.name, scope: args.scope, value },
        args.range,
      ),
      ROLLUP_READ_CAP,
    );
    return { count: rows.reduce((total, r) => total + r.count, 0), truncated };
  },
  returns: metricView,
});

/**
 * Top values of a dimension (breakdown), ranked by count, from at most `ROLLUP_READ_CAP` `day`
 * rollup rows; `truncated` is set when more rows match.
 */
export const top = query({
  args: {
    dimension: v.string(),
    limit: v.optional(v.number()),
    name: v.string(),
    range: v.optional(rangeValidator),
    scope: v.string(),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("dimension", args.dimension);
    assertRange(args.range);
    assertCount("limit", args.limit);
    const limit = Math.min(args.limit ?? 20, 100);
    const { rows, truncated } = await takeCapped(
      topRows(ctx, args),
      ROLLUP_READ_CAP,
    );

    const counts = new Map<string, number>();
    for (const r of rows) {
      if (r.dim !== args.dimension) continue;
      counts.set(r.val, (counts.get(r.val) ?? 0) + r.count);
    }

    const ranked = [...counts.entries()]
      .map(([value, count]) => ({ count, value }))
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
    return { rows: ranked, truncated };
  },
  returns: topView,
});

/**
 * Bucketed counts over a range, optionally filtered by one dimension value. Reads at most
 * `ROLLUP_READ_CAP` rollup rows (one per bucket), oldest first; `truncated` is set when newer
 * buckets are left out.
 */
export const timeseries = query({
  args: {
    granularity: granularityValidator,
    name: v.string(),
    range: rangeValidator,
    scope: v.string(),
    where: v.optional(whereValidator),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("where.dim", args.where?.dim);
    assertRange(args.range);
    const gran: Granularity = args.granularity;
    const dim = args.where ? args.where.dim : TOTAL;
    const value = args.where ? valueKey(args.where.val) : TOTAL;

    const { rows, truncated } = await takeCapped(
      seriesInRange(
        ctx,
        { dim, granularity: gran, name: args.name, scope: args.scope, value },
        args.range,
      ),
      ROLLUP_READ_CAP,
    );
    return {
      points: rows.map((r) => ({ bucket: r.bucket, count: r.count })),
      truncated,
    };
  },
  returns: timeseriesView,
});

/**
 * DAU (mean distinct subjects per `size` bucket), WAU and MAU (subjects last seen in the 7 and 30
 * days before `to`), and the per-bucket trend, oldest bucket first.
 */
function uniquesOf(
  subjects: readonly { lastSeen: number; subjectRef: string }[],
  size: number,
  to: number,
) {
  const trendBuckets = new Map<number, Set<string>>();
  let mau = 0;
  let wau = 0;
  const dayMs = 24 * 60 * 60 * 1000;
  const wauCutoff = to - 7 * dayMs;
  const mauCutoff = to - 30 * dayMs;

  for (const s of subjects) {
    mau += s.lastSeen >= mauCutoff ? 1 : 0;
    wau += s.lastSeen >= wauCutoff ? 1 : 0;
    const bucket = Math.floor(s.lastSeen / size) * size;
    const set = trendBuckets.get(bucket) ?? new Set<string>();
    set.add(s.subjectRef);
    trendBuckets.set(bucket, set);
  }

  const trend = [...trendBuckets.entries()]
    .map(([bucket, set]) => ({ bucket, uniques: set.size }))
    .sort((a, b) => a.bucket - b.bucket);

  const dau =
    trend.length > 0
      ? Math.round(trend.reduce((sum, p) => sum + p.uniques, 0) / trend.length)
      : 0;

  return { dau, mau, trend, wau };
}

/**
 * DAU/WAU/MAU distinct-subject counts from the subjects table. Reads at most
 * `UNIQUES_SUBJECT_CAP` subjects, newest last-seen first, so the `wau` / `mau` windows ending at
 * `to` stay exact longest; `truncated` is set when older subjects are left out.
 */
export const uniques = query({
  args: {
    granularity: granularityValidator,
    range: rangeValidator,
    scope: v.string(),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertRange(args.range);
    const now = Date.now();
    const to = args.range.to ?? now;
    const from = args.range.from ?? to - 30 * 24 * 60 * 60 * 1000;

    const { rows: subjects, truncated } = await takeCapped(
      ctx.db
        .query("subjects")
        .withIndex("by_scope_lastSeen", (q) =>
          q.eq("scope", args.scope).gte("lastSeen", from).lte("lastSeen", to),
        )
        .order("desc"),
      UNIQUES_SUBJECT_CAP,
    );

    return {
      ...uniquesOf(subjects, bucketSize(args.granularity), to),
      truncated,
    };
  },
  returns: uniquesView,
});

type Progress = { ts: number; used: Map<string, number> };
type StepEvents = { timestamps: Map<string, number[]>; truncated: boolean };

/**
 * Read at most `cap` events of one step name inside the window, oldest first, and group their
 * timestamps by subject, in index order. Events without a subject are skipped.
 */
async function readStep(
  ctx: QueryCtx,
  window: { from: number; scope: string; to: number },
  step: { cap: number; name: string },
): Promise<StepEvents> {
  const { from, scope, to } = window;
  const { rows, truncated } = await takeCapped(
    ctx.db
      .query("events")
      .withIndex("by_scope_name_ts", (q) =>
        q
          .eq("scope", scope)
          .eq("name", step.name)
          .gte("ts", from)
          .lte("ts", to),
      ),
    step.cap,
  );
  // Each subject's timestamps, in index order (oldest first).
  const timestamps = new Map<string, number[]>();
  for (const event of rows) {
    if (event.subjectRef === undefined) continue;
    const subjectTimestamps = timestamps.get(event.subjectRef) ?? [];
    subjectTimestamps.push(event.ts);
    timestamps.set(event.subjectRef, subjectTimestamps);
  }
  return { timestamps, truncated };
}

/** One funnel step: its name and the events read for that name. */
type StepRead = { events: StepEvents; name: string };

/**
 * Read each distinct step name once, in parallel; a repeated name shares the first read. The
 * names share `FUNNEL_READ_CAP` in equal parts, at most `FUNNEL_STEP_CAP` each.
 */
async function readSteps(
  ctx: QueryCtx,
  window: { from: number; scope: string; to: number },
  steps: { first: string; rest: readonly string[] },
): Promise<{ first: StepRead; rest: StepRead[] }> {
  const cap = Math.min(
    FUNNEL_STEP_CAP,
    Math.floor(FUNNEL_READ_CAP / new Set([steps.first, ...steps.rest]).size) -
      1,
  );
  const reads = new Map<string, Promise<StepEvents>>();
  const read = async (name: string): Promise<StepRead> => {
    const events = reads.get(name) ?? readStep(ctx, window, { cap, name });
    reads.set(name, events);
    return { events: await events, name };
  };
  const first = read(steps.first);
  const rest = Promise.all(steps.rest.map(async (name) => read(name)));
  return { first: await first, rest: await rest };
}

/**
 * The qualified subjects that reach step `name` at or after the time they reached the step
 * before, using a later event of `name` than any used before. Updates their progress.
 */
function advance(
  qualified: Map<string, Progress>,
  name: string,
  times: Map<string, number[]>,
): Map<string, Progress> {
  const next = new Map<string, Progress>();
  for (const [subject, progress] of qualified) {
    const timestamps = times.get(subject) ?? [];
    const start = (progress.used.get(name) ?? -1) + 1;
    const index = timestamps.findIndex(
      (ts, position) => position >= start && ts >= progress.ts,
    );
    const ts = timestamps[index];
    if (index >= 0 && ts !== undefined) {
      progress.ts = ts;
      progress.used.set(name, index);
      next.set(subject, progress);
    }
  }
  return next;
}

/** Per step, in order: the count of subjects that reached it and the rate against the first step. */
function funnelSteps(steps: {
  first: StepRead;
  rest: readonly StepRead[];
}): { count: number; name: string; rate: number }[] {
  const { first, rest } = steps;
  // Per qualified subject: the time it reached the last step, and for each step name the
  // position of the last event used, so a repeated name must use a later event.
  let qualified = new Map<string, Progress>(
    [...first.events.timestamps.entries()].flatMap(([subject, timestamps]) =>
      timestamps
        .slice(0, 1)
        .map(
          (ts) => [subject, { ts, used: new Map([[first.name, 0]]) }] as const,
        ),
    ),
  );
  const firstCount = qualified.size;
  const results = [{ count: firstCount, name: first.name, rate: 1 }];
  for (const { events, name } of rest) {
    qualified = advance(qualified, name, events.timestamps);
    results.push({
      count: qualified.size,
      name,
      rate: firstCount > 0 ? qualified.size / firstCount : 0,
    });
  }
  return results;
}

/**
 * Ordered step conversion over raw events, keyed by subjectRef. Each distinct step name is read
 * once, at most `FUNNEL_STEP_CAP` events and its equal share of `FUNNEL_READ_CAP`, oldest first;
 * `truncated` is set when any step has more. A repeated step name needs a later event each time.
 */
export const funnel = query({
  args: {
    range: rangeValidator,
    scope: v.string(),
    steps: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const [first, ...rest] = args.steps;
    if (first === undefined || rest.length === 0) {
      throw new Error("Funnel requires at least 2 steps");
    }
    assertNonEmpty("scope", args.scope);
    for (const step of args.steps) assertNonEmpty("steps[]", step);
    assertRange(args.range);
    const now = Date.now();
    const to = args.range.to ?? now;
    const from = args.range.from ?? to - 30 * 24 * 60 * 60 * 1000;

    const steps = await readSteps(
      ctx,
      { from, scope: args.scope, to },
      { first, rest },
    );

    return {
      steps: funnelSteps(steps),
      truncated: [steps.first, ...steps.rest].some(
        (step) => step.events.truncated,
      ),
    };
  },
  returns: funnelView,
});

/**
 * Group subjects into cohorts by first-seen bucket, oldest first, with the share of each cohort
 * last seen in each of the `periods` buckets after it.
 */
function cohortsOf(
  subjects: readonly { firstSeen: number; lastSeen: number }[],
  size: number,
  periods: number,
) {
  const cohortMap = new Map<
    number,
    { firstSeen: number; lastSeen: number }[]
  >();
  for (const s of subjects) {
    const cohort = Math.floor(s.firstSeen / size) * size;
    const list = cohortMap.get(cohort) ?? [];
    list.push({ firstSeen: s.firstSeen, lastSeen: s.lastSeen });
    cohortMap.set(cohort, list);
  }

  return [...cohortMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([cohort, members]) => ({
      cohort,
      retained: Array.from({ length: periods }, (_, index) => {
        const periodStart = cohort + (index + 1) * size;
        const periodEnd = periodStart + size;
        const count = members.filter(
          (m) => m.lastSeen >= periodStart && m.lastSeen < periodEnd,
        ).length;
        return count / members.length;
      }),
      size: members.length,
    }));
}

/**
 * Cohort return rates by first-seen period, from at most `RETENTION_SUBJECT_CAP` subjects (earliest
 * first-seen first); `truncated` is set when more match.
 */
export const retention = query({
  args: {
    cohortRange: rangeValidator,
    granularity: v.optional(granularityValidator),
    periods: v.number(),
    scope: v.string(),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertRange(args.cohortRange);
    assertCount("periods", args.periods);
    const gran: Granularity = args.granularity ?? "day";
    const size = bucketSize(gran);
    const now = Date.now();
    const to = args.cohortRange.to ?? now;
    const from = args.cohortRange.from ?? to - args.periods * size;
    const periods = Math.min(args.periods, 30);

    const { rows: subjects, truncated } = await takeCapped(
      ctx.db
        .query("subjects")
        .withIndex("by_scope_firstSeen", (q) =>
          q.eq("scope", args.scope).gte("firstSeen", from).lte("firstSeen", to),
        ),
      RETENTION_SUBJECT_CAP,
    );

    return { cohorts: cohortsOf(subjects, size, periods), truncated };
  },
  returns: retentionView,
});

/** Whether `props` has the `where` dimension at the `where` value; true without `where`. */
function matchesWhere(
  props: Record<string, Scalar>,
  where: undefined | { dim: string; val: Scalar },
): boolean {
  if (!where) return true;
  const pv = props[where.dim];
  return pv !== undefined && valueKey(pv) === valueKey(where.val);
}

/**
 * Bin the numeric `measure` of each event that matches `where` into ascending upper-bound bins;
 * values above the last bound count as `overflow`. Non-numeric values are skipped.
 */
function histogram(
  events: readonly { props: Record<string, Scalar> }[],
  args: {
    buckets: number[];
    measure: string;
    where?: { dim: string; val: Scalar };
  },
) {
  const { buckets, measure, where } = args;
  const bins = [...buckets]
    .sort((a, b) => a - b)
    .map((upper) => ({ count: 0, upper }));
  let overflow = 0;
  let count = 0;
  let sum = 0;
  for (const e of events) {
    if (!matchesWhere(e.props, where)) continue;
    const m = e.props[measure];
    if (typeof m !== "number") continue;
    count += 1;
    sum += m;
    const bin = bins.find((b) => m <= b.upper);
    if (bin) {
      bin.count += 1;
    } else {
      overflow += 1;
    }
  }
  return { bins, count, overflow, sum };
}

/**
 * Histogram of a numeric measure over raw events: ascending upper-bound bins +
 * an overflow bucket. A value `m` falls in the first bin whose `upper >= m`;
 * values above the last bound land in `overflow`. Non-numeric measure values are
 * ignored. `count`/`sum` give the population size and total (so mean = sum/count).
 * Index-backed (`by_scope_name_ts`) and bounded: reads at most `DISTRIBUTION_EVENT_CAP` events,
 * oldest first, before applying `where`, and sets `truncated` when more match. Computed from raw
 * events, like `funnel` (`retention` reads `subjects` first/last-seen rows instead).
 */
export const distribution = query({
  args: {
    buckets: v.array(v.number()),
    measure: v.string(),
    name: v.string(),
    range: v.optional(rangeValidator),
    scope: v.string(),
    where: v.optional(whereValidator),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("measure", args.measure);
    assertNonEmpty("where.dim", args.where?.dim);
    assertRange(args.range);
    if (!args.buckets.every(Number.isFinite)) {
      throw invalidInput("INVALID_BUCKETS", "buckets must be finite numbers");
    }

    const now = Date.now();
    const to = args.range?.to ?? now;
    const from = args.range?.from ?? 0;

    const { rows: events, truncated } = await takeCapped(
      ctx.db
        .query("events")
        .withIndex("by_scope_name_ts", (q) =>
          q
            .eq("scope", args.scope)
            .eq("name", args.name)
            .gte("ts", from)
            .lte("ts", to),
        ),
      DISTRIBUTION_EVENT_CAP,
    );

    return { ...histogram(events, args), truncated };
  },
  returns: distributionView,
});

type Cursor = { creationTime?: number; ts: number };

/**
 * Parse a `list` or `sessions` cursor: `"<ts>:<_creationTime>"` of the last row returned, or the
 * older `"<ts>"` form, which resumes strictly before `ts`. Each part must be the canonical string
 * of a finite number, so `""`, blank and malformed cursors are rejected instead of restarting.
 */
function parseCursor(
  cursor: null | string,
  verb: "list" | "sessions" = "list",
): Cursor | null {
  if (cursor === null) return null;
  const parts = cursor.split(":");
  const numbers = parts.map(Number);
  const valid =
    parts.length <= 2 &&
    numbers.every(
      (n, index) => Number.isFinite(n) && String(n) === parts[index],
    );
  const [ts, creationTime] = numbers;
  if (!valid || ts === undefined)
    throw invalidInput(
      "INVALID_CURSOR",
      `cursor is not a value returned by ${verb}`,
    );
  return creationTime === undefined ? { ts } : { creationTime, ts };
}

/**
 * The first `numItems` rows, whether more exist, and the cursor of the last row returned:
 * `"<cursorTs>:<_creationTime>"`, or `""` for an empty page.
 */
function pageOf<T extends { _creationTime: number }>(
  rows: T[],
  numItems: number,
  cursorTs: (row: T) => number,
) {
  const hasMore = rows.length > numItems;
  const page = hasMore ? rows.slice(0, numItems) : rows;
  const last = page.at(-1);
  return {
    continueCursor: last ? `${cursorTs(last)}:${last._creationTime}` : "",
    isDone: !hasMore,
    page,
  };
}

/** Events of `(scope, name)` at `ts` created before `creationTime`, newest first. */
async function eventsAtTs(
  ctx: QueryCtx,
  args: { name: string; scope: string },
  at: { creationTime: number; limit: number; ts: number },
): Promise<Doc<"events">[]> {
  const { creationTime, limit, ts } = at;
  return await ctx.db
    .query("events")
    .withIndex("by_scope_name_ts", (q) =>
      q
        .eq("scope", args.scope)
        .eq("name", args.name)
        .eq("ts", ts)
        .lt("_creationTime", creationTime),
    )
    .order("desc")
    .take(limit);
}

/**
 * Events of `(scope, name)` after `after`, newest first, at most `numItems + 1`: first the events
 * at the cursor's `ts` created before it, then the events below that `ts`.
 */
async function readEvents(
  ctx: QueryCtx,
  args: { name: string; scope: string },
  page: { after: Cursor | null; numItems: number },
): Promise<Doc<"events">[]> {
  const { after, numItems } = page;
  let rows: Doc<"events">[] = [];
  if (after?.creationTime !== undefined) {
    rows = await eventsAtTs(ctx, args, {
      creationTime: after.creationTime,
      limit: numItems + 1,
      ts: after.ts,
    });
  }
  if (rows.length <= numItems) {
    const older = await ctx.db
      .query("events")
      .withIndex("by_scope_name_ts", (q) => {
        const base = q.eq("scope", args.scope).eq("name", args.name);
        return after === null ? base : base.lt("ts", after.ts);
      })
      .order("desc")
      .take(numItems + 1 - rows.length);
    rows = rows.concat(older);
  }
  return rows;
}

/** Project a stored event row to its public view. */
function toEventView(e: Doc<"events">) {
  return {
    _creationTime: e._creationTime,
    _id: e._id,
    ...(e.dedupeKey === undefined ? {} : { dedupeKey: e.dedupeKey }),
    name: e.name,
    props: e.props,
    scope: e.scope,
    seq: e.seq,
    ...(e.sessionRef === undefined ? {} : { sessionRef: e.sessionRef }),
    ...(e.subjectRef === undefined ? {} : { subjectRef: e.subjectRef }),
    ts: e.ts,
  };
}

/** Paginated raw events for an event name, newest first; `numItems` is clamped to `LIST_PAGE_CAP`. */
export const list = query({
  args: {
    name: v.string(),
    paginationOpts: v.object({
      cursor: v.union(v.string(), v.null()),
      numItems: v.number(),
    }),
    scope: v.string(),
  },
  handler: async (ctx, args) => {
    // `.paginate()` is not supported inside a Convex component, so paginate manually,
    // newest first, on `by_scope_name_ts` (whose last key is the implicit `_creationTime`).
    // The cursor is the last event's `(ts, _creationTime)`: first finish the events at that
    // `ts` created before it, then continue below that `ts`. Each phase reads at most
    // `numItems + 1` events, so events sharing a `ts` are never skipped or repeated.
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    const { cursor } = args.paginationOpts;
    assertCount("numItems", args.paginationOpts.numItems);
    const numItems = Math.min(args.paginationOpts.numItems, LIST_PAGE_CAP);
    const after = parseCursor(cursor);
    const rows = await readEvents(ctx, args, { after, numItems });
    const result = pageOf(rows, numItems, (e) => e.ts);
    return { ...result, page: result.page.map(toEventView) };
  },
  returns: eventPage,
});

/** Project a stored session row to its public view. */
function toSessionView(s: Doc<"sessions">) {
  return {
    ...(s.endTs === undefined ? {} : { endTs: s.endTs }),
    eventCount: s.eventCount,
    lastTs: s.lastTs,
    scope: s.scope,
    sessionRef: s.sessionRef,
    startTs: s.startTs,
    ...(s.subjectRef === undefined ? {} : { subjectRef: s.subjectRef }),
  };
}

/** One session by `sessionRef`, or `null` when none is stored (never tracked, or pruned). */
export const session = query({
  args: { scope: v.string(), sessionRef: v.string() },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("sessionRef", args.sessionRef);
    const row = await ctx.db
      .query("sessions")
      .withIndex("by_scope_session", (q) =>
        q.eq("scope", args.scope).eq("sessionRef", args.sessionRef),
      )
      .unique();
    return row === null ? null : toSessionView(row);
  },
  returns: v.union(sessionView, v.null()),
});

type SessionFilter = { scope: string; subjectRef?: string | undefined };

/** Sessions of the filter that start at `ts` and were created before `creationTime`, newest first. */
function sessionsAtStart(
  ctx: QueryCtx,
  filter: SessionFilter,
  at: { creationTime: number; ts: number },
) {
  const { scope, subjectRef } = filter;
  const { creationTime, ts } = at;
  return subjectRef === undefined
    ? ctx.db
        .query("sessions")
        .withIndex("by_scope_startTs", (q) =>
          q
            .eq("scope", scope)
            .eq("startTs", ts)
            .lt("_creationTime", creationTime),
        )
    : ctx.db
        .query("sessions")
        .withIndex("by_scope_subject_startTs", (q) =>
          q
            .eq("scope", scope)
            .eq("subjectRef", subjectRef)
            .eq("startTs", ts)
            .lt("_creationTime", creationTime),
        );
}

/**
 * Sessions of the filter that start at or after `lo` and below `below` (once paging) or up to and
 * including `hi`.
 */
function sessionsBefore(
  ctx: QueryCtx,
  filter: SessionFilter,
  bounds: { below?: number; hi: number; lo: number },
) {
  const { scope, subjectRef } = filter;
  const { below, hi, lo } = bounds;
  return subjectRef === undefined
    ? ctx.db.query("sessions").withIndex("by_scope_startTs", (q) => {
        const from = q.eq("scope", scope).gte("startTs", lo);
        return below === undefined
          ? from.lte("startTs", hi)
          : from.lt("startTs", below);
      })
    : ctx.db.query("sessions").withIndex("by_scope_subject_startTs", (q) => {
        const from = q
          .eq("scope", scope)
          .eq("subjectRef", subjectRef)
          .gte("startTs", lo);
        return below === undefined
          ? from.lte("startTs", hi)
          : from.lt("startTs", below);
      });
}

/** Sessions after `after`, newest `startTs` first, at most `numItems + 1`. */
async function readSessions(
  ctx: QueryCtx,
  args: SessionFilter & { range?: { from?: number; to?: number } },
  page: { after: Cursor | null; numItems: number },
): Promise<Doc<"sessions">[]> {
  const { after, numItems } = page;
  let rows: Doc<"sessions">[] = [];
  if (after?.creationTime !== undefined) {
    rows = await sessionsAtStart(ctx, args, {
      creationTime: after.creationTime,
      ts: after.ts,
    })
      .order("desc")
      .take(numItems + 1);
  }
  if (rows.length <= numItems) {
    const older = sessionsBefore(ctx, args, {
      // Below the cursor's `startTs` once paging, otherwise up to and including `range.to`.
      ...(after === null ? {} : { below: after.ts }),
      hi: args.range?.to ?? Infinity,
      lo: args.range?.from ?? -Infinity,
    });
    rows = rows.concat(
      await older.order("desc").take(numItems + 1 - rows.length),
    );
  }
  return rows;
}

/**
 * Sessions of a scope, or of one `subjectRef`, newest `startTs` first, with `startTs` inside the
 * optional inclusive `range`. Paginates like `list` (`numItems` clamped to `LIST_PAGE_CAP`), on
 * `by_scope_startTs` or `by_scope_subject_startTs`; the cursor is the last session's
 * `(startTs, _creationTime)`, and each phase reads at most `numItems + 1` sessions.
 */
export const sessions = query({
  args: {
    paginationOpts: v.object({
      cursor: v.union(v.string(), v.null()),
      numItems: v.number(),
    }),
    range: v.optional(rangeValidator),
    scope: v.string(),
    subjectRef: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("subjectRef", args.subjectRef);
    assertRange(args.range);
    assertCount("numItems", args.paginationOpts.numItems);
    const numItems = Math.min(args.paginationOpts.numItems, LIST_PAGE_CAP);
    const after = parseCursor(args.paginationOpts.cursor, "sessions");
    const rows = await readSessions(ctx, args, { after, numItems });
    const result = pageOf(rows, numItems, (s) => s.startTs);
    return { ...result, page: result.page.map(toSessionView) };
  },
  returns: sessionPage,
});

/** Read a single config value for a scope. */
export const configGet = query({
  args: { key: v.string(), scope: v.string() },
  handler: async (ctx, args) => {
    const entry = await ctx.db
      .query("config")
      .withIndex("by_scope_key", (q) =>
        q.eq("scope", args.scope).eq("key", args.key),
      )
      .unique();
    return entry?.value ?? null;
  },
  returns: v.union(v.string(), v.null()),
});
