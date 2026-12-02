import { query } from "./_generated/server.js";
import type { QueryCtx } from "./_generated/server.js";
import type { Doc } from "./_generated/dataModel.js";
import { components } from "./_generated/api.js";
import { v } from "convex/values";
import { ShardedCounter } from "@convex-dev/sharded-counter";
import {
  rangeValidator,
  whereValidator,
  granularityValidator,
  metricView,
  topView,
  timeseriesView,
  uniquesView,
  funnelView,
  retentionView,
  eventPage,
  sessionView,
  sessionPage,
  distributionView,
  assertCount,
  assertNonEmpty,
  assertRange,
  invalidInput,
} from "./validators.js";
import { bucketStart, bucketSize, tupleKey, valKey } from "../shared.js";
import type { Granularity } from "../shared.js";

const counter = new ShardedCounter(components.shardedCounter as never, {
  defaultShards: 16,
});

const TOTAL = "";

/** Most rollup rows one `metric` (rollup path) or `top` call reads. */
const ROLLUP_READ_CAP = 10000;
/** Most subjects one `uniques` call reads. */
const UNIQUES_SUBJECT_CAP = 10000;
/** Most events one `funnel` call reads per step. */
const FUNNEL_STEP_CAP = 10000;
/**
 * Most events one `funnel` call reads in total, below Convex's 32,000-document read limit. Its
 * distinct step names share it equally (each also reads the one extra event that sets `truncated`).
 */
const FUNNEL_READ_CAP = 30000;
/** Most subjects one `retention` call reads. */
const RETENTION_SUBJECT_CAP = 10000;
/** Most events one `distribution` call reads, below Convex's 32,000-document read limit. */
const DISTRIBUTION_EVENT_CAP = 30000;
/** Largest `list` page; a larger `numItems` is clamped to it. */
const LIST_PAGE_CAP = 1000;

/**
 * Take at most `cap` rows of `query`, in its index order. Reads `cap + 1` so `truncated` is
 * `true` only when more rows exist, not when exactly `cap` rows match.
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
  range: { from?: number; to?: number } | undefined,
  granularity: Granularity,
): { lo: number; hi: number } {
  return {
    lo: range?.from === undefined ? -Infinity : bucketStart(range.from, granularity),
    hi: range?.to === undefined ? Infinity : bucketStart(range.to, granularity),
  };
}

/** Rollup rows of one `(dim, val)` series with `bucket` inside the range, oldest bucket first. */
function seriesInRange(
  ctx: QueryCtx,
  scope: string,
  name: string,
  granularity: Granularity,
  dim: string,
  val: string,
  range: { from?: number; to?: number } | undefined,
) {
  const { lo, hi } = bucketBounds(range, granularity);
  return ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_dim_val_bucket", (q) =>
      q
        .eq("scope", scope)
        .eq("name", name)
        .eq("granularity", granularity)
        .eq("dim", dim)
        .eq("val", val)
        .gte("bucket", lo)
        .lte("bucket", hi),
    );
}

/**
 * Rollup rows `top` reads. Without range bounds it reads only `dimension`'s rows; with a bound it
 * reads every dimension's rows of the buckets in range (oldest first) and `top` skips the others.
 */
function topRows(
  ctx: QueryCtx,
  scope: string,
  name: string,
  dimension: string,
  range: { from?: number; to?: number } | undefined,
) {
  if (range?.from === undefined && range?.to === undefined) {
    return ctx.db
      .query("rollups")
      .withIndex("by_scope_name_gran_dim_val_bucket", (q) =>
        q.eq("scope", scope).eq("name", name).eq("granularity", "day").eq("dim", dimension),
      );
  }
  const { lo, hi } = bucketBounds(range, "day");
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
    scope: v.string(),
    name: v.string(),
    range: v.optional(rangeValidator),
    where: v.optional(whereValidator),
  },
  returns: metricView,
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("where.dim", args.where?.dim);
    assertRange(args.range);
    const dim = args.where ? args.where.dim : TOTAL;
    const val = args.where ? valKey(args.where.val) : TOTAL;

    if (!args.range && !args.where) {
      return { count: await counter.count(ctx, tupleKey(args.scope, args.name)), truncated: false };
    }

    const { rows, truncated } = await takeCapped(
      seriesInRange(ctx, args.scope, args.name, "day", dim, val, args.range),
      ROLLUP_READ_CAP,
    );
    return { count: rows.reduce((total, r) => total + r.count, 0), truncated };
  },
});

/**
 * Top values of a dimension (breakdown), ranked by count, from at most `ROLLUP_READ_CAP` `day`
 * rollup rows; `truncated` is set when more rows match.
 */
export const top = query({
  args: {
    scope: v.string(),
    name: v.string(),
    dimension: v.string(),
    range: v.optional(rangeValidator),
    limit: v.optional(v.number()),
  },
  returns: topView,
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("dimension", args.dimension);
    assertRange(args.range);
    assertCount("limit", args.limit);
    const limit = Math.min(args.limit ?? 20, 100);
    const { rows, truncated } = await takeCapped(
      topRows(ctx, args.scope, args.name, args.dimension, args.range),
      ROLLUP_READ_CAP,
    );

    const counts = new Map<string, number>();
    for (const r of rows) {
      if (r.dim !== args.dimension) continue;
      counts.set(r.val, (counts.get(r.val) ?? 0) + r.count);
    }

    const ranked = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
    return { rows: ranked, truncated };
  },
});

/**
 * Bucketed counts over a range, optionally filtered by one dimension value. Reads at most
 * `ROLLUP_READ_CAP` rollup rows (one per bucket), oldest first; `truncated` is set when newer
 * buckets are left out.
 */
export const timeseries = query({
  args: {
    scope: v.string(),
    name: v.string(),
    granularity: granularityValidator,
    range: rangeValidator,
    where: v.optional(whereValidator),
  },
  returns: timeseriesView,
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("where.dim", args.where?.dim);
    assertRange(args.range);
    const gran: Granularity = args.granularity;
    const dim = args.where ? args.where.dim : TOTAL;
    const val = args.where ? valKey(args.where.val) : TOTAL;

    const { rows, truncated } = await takeCapped(
      seriesInRange(ctx, args.scope, args.name, gran, dim, val, args.range),
      ROLLUP_READ_CAP,
    );
    return { points: rows.map((r) => ({ bucket: r.bucket, count: r.count })), truncated };
  },
});

/**
 * DAU/WAU/MAU distinct-subject counts from the subjects table. Reads at most
 * `UNIQUES_SUBJECT_CAP` subjects, newest last-seen first, so the `wau` / `mau` windows ending at
 * `to` stay exact longest; `truncated` is set when older subjects are left out.
 */
export const uniques = query({
  args: {
    scope: v.string(),
    range: rangeValidator,
    granularity: granularityValidator,
  },
  returns: uniquesView,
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

    const size = bucketSize(args.granularity);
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

    return { dau, wau, mau, trend, truncated };
  },
});

/**
 * Ordered step conversion over raw events, keyed by subjectRef. Each distinct step name is read
 * once, at most `FUNNEL_STEP_CAP` events and its equal share of `FUNNEL_READ_CAP`, oldest first;
 * `truncated` is set when any step has more. A repeated step name needs a later event each time.
 */
export const funnel = query({
  args: {
    scope: v.string(),
    steps: v.array(v.string()),
    range: rangeValidator,
  },
  returns: funnelView,
  handler: async (ctx, args) => {
    if (args.steps.length < 2) {
      throw new Error("Funnel requires at least 2 steps");
    }
    assertNonEmpty("scope", args.scope);
    for (const step of args.steps) assertNonEmpty("steps[]", step);
    assertRange(args.range);
    const now = Date.now();
    const to = args.range.to ?? now;
    const from = args.range.from ?? to - 30 * 24 * 60 * 60 * 1000;

    const names = [...new Set(args.steps)];
    const perName = Math.min(FUNNEL_STEP_CAP, Math.floor(FUNNEL_READ_CAP / names.length) - 1);
    const byName = new Map(
      await Promise.all(
        names.map(async (name) => {
          const { rows, truncated } = await takeCapped(
            ctx.db
              .query("events")
              .withIndex("by_scope_name_ts", (q) =>
                q.eq("scope", args.scope).eq("name", name).gte("ts", from).lte("ts", to),
              ),
            perName,
          );
          // Each subject's timestamps, in index order (oldest first).
          const timestamps = new Map<string, number[]>();
          for (const event of rows) {
            if (event.subjectRef === undefined) continue;
            const subjectTimestamps = timestamps.get(event.subjectRef) ?? [];
            subjectTimestamps.push(event.ts);
            timestamps.set(event.subjectRef, subjectTimestamps);
          }
          return [name, { timestamps, truncated }] as const;
        }),
      ),
    );

    // Per qualified subject: the time it reached the last step, and for each step name the
    // position of the last event used, so a repeated name must use a later event.
    type Progress = { ts: number; used: Map<string, number> };
    const first = args.steps[0]!;
    let qualified = new Map<string, Progress>(
      [...byName.get(first)!.timestamps.entries()].map(([subject, timestamps]) => [
        subject,
        { ts: timestamps[0]!, used: new Map([[first, 0]]) },
      ]),
    );
    const firstCount = qualified.size;
    const results: Array<{ name: string; count: number; rate: number }> = [
      { name: first, count: firstCount, rate: 1 },
    ];

    for (const name of args.steps.slice(1)) {
      const thisTimes = byName.get(name)!.timestamps;
      const next = new Map<string, Progress>();
      for (const [subject, progress] of qualified) {
        const timestamps = thisTimes.get(subject) ?? [];
        let index = (progress.used.get(name) ?? -1) + 1;
        while (index < timestamps.length && timestamps[index]! < progress.ts) index++;
        if (index < timestamps.length) {
          progress.ts = timestamps[index]!;
          progress.used.set(name, index);
          next.set(subject, progress);
        }
      }
      results.push({
        name,
        count: next.size,
        rate: firstCount > 0 ? next.size / firstCount : 0,
      });
      qualified = next;
    }

    return { steps: results, truncated: [...byName.values()].some((s) => s.truncated) };
  },
});

/**
 * Cohort return rates by first-seen period, from at most `RETENTION_SUBJECT_CAP` subjects (earliest
 * first-seen first); `truncated` is set when more match.
 */
export const retention = query({
  args: {
    scope: v.string(),
    cohortRange: rangeValidator,
    periods: v.number(),
    granularity: v.optional(granularityValidator),
  },
  returns: retentionView,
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

    const cohortMap = new Map<
      number,
      Array<{ firstSeen: number; lastSeen: number }>
    >();
    for (const s of subjects) {
      const cohort = Math.floor(s.firstSeen / size) * size;
      const list = cohortMap.get(cohort) ?? [];
      list.push({ firstSeen: s.firstSeen, lastSeen: s.lastSeen });
      cohortMap.set(cohort, list);
    }

    const cohorts = [...cohortMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([cohort, members]) => {
        const retained: number[] = [];
        for (let p = 1; p <= periods; p++) {
          const periodStart = cohort + p * size;
          const periodEnd = periodStart + size;
          let count = 0;
          for (const m of members) {
            if (m.lastSeen >= periodStart && m.lastSeen < periodEnd) count++;
          }
          retained.push(count / members.length);
        }
        return { cohort, size: members.length, retained };
      });
    return { cohorts, truncated };
  },
});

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
    scope: v.string(),
    name: v.string(),
    measure: v.string(),
    buckets: v.array(v.number()),
    range: v.optional(rangeValidator),
    where: v.optional(whereValidator),
  },
  returns: distributionView,
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    assertNonEmpty("measure", args.measure);
    assertNonEmpty("where.dim", args.where?.dim);
    assertRange(args.range);
    if (!args.buckets.every(Number.isFinite)) {
      throw invalidInput("INVALID_BUCKETS", "buckets must be finite numbers");
    }
    const bins = [...args.buckets]
      .sort((a, b) => a - b)
      .map((upper) => ({ upper, count: 0 }));
    let overflow = 0;
    let count = 0;
    let sum = 0;

    const now = Date.now();
    const to = args.range?.to ?? now;
    const from = args.range?.from ?? 0;

    const { rows: events, truncated } = await takeCapped(
      ctx.db
        .query("events")
        .withIndex("by_scope_name_ts", (q) =>
          q.eq("scope", args.scope).eq("name", args.name).gte("ts", from).lte("ts", to),
        ),
      DISTRIBUTION_EVENT_CAP,
    );

    for (const e of events) {
      if (args.where) {
        const pv = e.props[args.where.dim];
        if (pv === undefined || valKey(pv) !== valKey(args.where.val)) continue;
      }
      const m = e.props[args.measure];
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

    return { bins, overflow, count, sum, truncated };
  },
});

/**
 * Parse a `list` or `sessions` cursor: `"<ts>:<_creationTime>"` of the last row returned, or the
 * older `"<ts>"` form, which resumes strictly before `ts`. Each part must be the canonical string
 * of a finite number, so `""`, blank and malformed cursors are rejected instead of restarting.
 */
function parseCursor(
  cursor: string | null,
  verb: "list" | "sessions" = "list",
): { ts: number; creationTime?: number } | null {
  if (cursor === null) return null;
  const parts = cursor.split(":");
  const numbers = parts.map(Number);
  const valid =
    parts.length <= 2 &&
    numbers.every((n, i) => Number.isFinite(n) && String(n) === parts[i]);
  if (!valid) throw invalidInput("INVALID_CURSOR", `cursor is not a value returned by ${verb}`);
  return { ts: numbers[0]!, creationTime: numbers[1] };
}

/** Paginated raw events for an event name, newest first; `numItems` is clamped to `LIST_PAGE_CAP`. */
export const list = query({
  args: {
    scope: v.string(),
    name: v.string(),
    paginationOpts: v.object({
      numItems: v.number(),
      cursor: v.union(v.string(), v.null()),
    }),
  },
  returns: eventPage,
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
    let rows: Doc<"events">[] = [];
    if (after?.creationTime !== undefined) {
      const { ts, creationTime } = after;
      rows = await ctx.db
        .query("events")
        .withIndex("by_scope_name_ts", (q) =>
          q
            .eq("scope", args.scope)
            .eq("name", args.name)
            .eq("ts", ts)
            .lt("_creationTime", creationTime),
        )
        .order("desc")
        .take(numItems + 1);
    }
    if (rows.length <= numItems) {
      const older = await ctx.db
        .query("events")
        .withIndex("by_scope_name_ts", (q) => {
          const base = q.eq("scope", args.scope).eq("name", args.name);
          return after !== null ? base.lt("ts", after.ts) : base;
        })
        .order("desc")
        .take(numItems + 1 - rows.length);
      rows = rows.concat(older);
    }

    const hasMore = rows.length > numItems;
    const page = hasMore ? rows.slice(0, numItems) : rows;
    const last = page.length > 0 ? page[page.length - 1]! : null;
    return {
      page: page.map((e) => ({
        _id: e._id as string,
        _creationTime: e._creationTime,
        scope: e.scope,
        name: e.name,
        subjectRef: e.subjectRef,
        sessionRef: e.sessionRef,
        props: e.props,
        ts: e.ts,
        seq: e.seq,
        dedupeKey: e.dedupeKey,
      })),
      isDone: !hasMore,
      continueCursor: last ? `${last.ts}:${last._creationTime}` : "",
    };
  },
});

/** Project a stored session row to its public view. */
function toSessionView(s: Doc<"sessions">) {
  return {
    scope: s.scope,
    sessionRef: s.sessionRef,
    subjectRef: s.subjectRef,
    startTs: s.startTs,
    lastTs: s.lastTs,
    endTs: s.endTs,
    eventCount: s.eventCount,
  };
}

/** One session by `sessionRef`, or `null` when none is stored (never tracked, or pruned). */
export const session = query({
  args: { scope: v.string(), sessionRef: v.string() },
  returns: v.union(sessionView, v.null()),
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
});

/**
 * Sessions of a scope, or of one `subjectRef`, newest `startTs` first, with `startTs` inside the
 * optional inclusive `range`. Paginates like `list` (`numItems` clamped to `LIST_PAGE_CAP`), on
 * `by_scope_startTs` or `by_scope_subject_startTs`; the cursor is the last session's
 * `(startTs, _creationTime)`, and each phase reads at most `numItems + 1` sessions.
 */
export const sessions = query({
  args: {
    scope: v.string(),
    subjectRef: v.optional(v.string()),
    range: v.optional(rangeValidator),
    paginationOpts: v.object({
      numItems: v.number(),
      cursor: v.union(v.string(), v.null()),
    }),
  },
  returns: sessionPage,
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("subjectRef", args.subjectRef);
    assertRange(args.range);
    assertCount("numItems", args.paginationOpts.numItems);
    const numItems = Math.min(args.paginationOpts.numItems, LIST_PAGE_CAP);
    const after = parseCursor(args.paginationOpts.cursor, "sessions");
    const { scope, subjectRef } = args;
    const lo = args.range?.from ?? -Infinity;
    // Below the cursor's `startTs` once paging, otherwise up to and including `range.to`.
    const below = after?.ts;
    const hi = args.range?.to ?? Infinity;

    let rows: Doc<"sessions">[] = [];
    if (after?.creationTime !== undefined) {
      const { ts, creationTime } = after;
      const sameStart =
        subjectRef === undefined
          ? ctx.db.query("sessions").withIndex("by_scope_startTs", (q) =>
              q.eq("scope", scope).eq("startTs", ts).lt("_creationTime", creationTime),
            )
          : ctx.db.query("sessions").withIndex("by_scope_subject_startTs", (q) =>
              q
                .eq("scope", scope)
                .eq("subjectRef", subjectRef)
                .eq("startTs", ts)
                .lt("_creationTime", creationTime),
            );
      rows = await sameStart.order("desc").take(numItems + 1);
    }
    if (rows.length <= numItems) {
      const older =
        subjectRef === undefined
          ? ctx.db.query("sessions").withIndex("by_scope_startTs", (q) => {
              const from = q.eq("scope", scope).gte("startTs", lo);
              return below === undefined ? from.lte("startTs", hi) : from.lt("startTs", below);
            })
          : ctx.db.query("sessions").withIndex("by_scope_subject_startTs", (q) => {
              const from = q.eq("scope", scope).eq("subjectRef", subjectRef).gte("startTs", lo);
              return below === undefined ? from.lte("startTs", hi) : from.lt("startTs", below);
            });
      rows = rows.concat(await older.order("desc").take(numItems + 1 - rows.length));
    }

    const hasMore = rows.length > numItems;
    const page = hasMore ? rows.slice(0, numItems) : rows;
    const last = page.length > 0 ? page[page.length - 1]! : null;
    return {
      page: page.map(toSessionView),
      isDone: !hasMore,
      continueCursor: last ? `${last.startTs}:${last._creationTime}` : "",
    };
  },
});

/** Read a single config value for a scope. */
export const configGet = query({
  args: { scope: v.string(), key: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const entry = await ctx.db
      .query("config")
      .withIndex("by_scope_key", (q) =>
        q.eq("scope", args.scope).eq("key", args.key),
      )
      .unique();
    return entry?.value ?? null;
  },
});
