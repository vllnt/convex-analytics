import { v } from "convex/values";

import type { Granularity, Scalar } from "../shared.js";
import { bucketStart, tupleKey, valueKey } from "../shared.js";

import { internal } from "./_generated/api.js";
import type { MutationCtx } from "./_generated/server.js";
import { internalMutation } from "./_generated/server.js";
import { assertNonEmpty, granularitiesValidator } from "./validators.js";

const MAINTENANCE_CAP = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_SESSION_IDLE_MS = 30 * 60 * 1000;
const TOTAL = "";
/**
 * Most documents one `backfill` reads (events, then existing rollup rows), below Convex's
 * 32,000-document read limit.
 */
const BACKFILL_READ_CAP = 30_000;
/** Most rollup rows one `backfill` deletes and inserts, below Convex's 16,000-document write limit. */
const BACKFILL_WRITE_CAP = 15_000;

export function guardBackfillSize(eventCount: number): void {
  if (eventCount > BACKFILL_READ_CAP) {
    throw new Error(
      "backfill requires at most 30000 retained events; existing rollups were preserved",
    );
  }
}

/**
 * Read a positive numeric config value for a scope, falling back to the default. A stored value
 * that is not a finite positive number (for example `"0"` written before `configSet` checked it)
 * is ignored, so it can never move the prune cutoff to now or later.
 */
async function readNumber(
  ctx: MutationCtx,
  setting: { fallback: number; key: string; scope: string },
): Promise<number> {
  const { fallback, key, scope } = setting;
  const entry = await ctx.db
    .query("config")
    .withIndex("by_scope_key", (q) => q.eq("scope", scope).eq("key", key))
    .unique();
  if (!entry) return fallback;
  const n = Number(entry.value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const SCOPE_BATCH = 100;

type ScopeArguments = { afterScope?: string; scope?: string };

/**
 * Schedule `run` once per scope after `afterScope` (one batch of `SCOPE_BATCH`), then schedule
 * itself for the next batch when this one was full.
 */
async function fanOutScopes(
  ctx: MutationCtx,
  afterScope: string | undefined,
  run: (arguments_: ScopeArguments) => Promise<unknown>,
): Promise<void> {
  const scopes = await ctx.db
    .query("scopes")
    .withIndex("by_scope", (q) =>
      afterScope === undefined ? q : q.gt("scope", afterScope),
    )
    .take(SCOPE_BATCH);
  await Promise.all(scopes.map((row) => run({ scope: row.scope })));
  const last = scopes.at(-1);
  if (scopes.length === SCOPE_BATCH && last !== undefined) {
    await run({ afterScope: last.scope });
  }
}

/** Delete one batch of events and closed sessions of `scope` older than `cutoff`. */
async function deleteStale(
  ctx: MutationCtx,
  scope: string,
  cutoff: number,
): Promise<{ events: number; sessions: number }> {
  const stale = await ctx.db
    .query("events")
    .withIndex("by_scope_ts", (q) => q.eq("scope", scope).lt("ts", cutoff))
    .take(MAINTENANCE_CAP);
  // A closed session has `endTs === lastTs` (closeSessions sets it; track reopens it).
  const staleSessions = await ctx.db
    .query("sessions")
    .withIndex("by_scope_endTs_lastTs", (q) =>
      q.eq("scope", scope).gte("endTs", -Infinity).lt("endTs", cutoff),
    )
    .take(MAINTENANCE_CAP);
  await Promise.all([
    ...stale.map((event) => ctx.db.delete("events", event._id)),
    ...staleSessions.map((session) => ctx.db.delete("sessions", session._id)),
  ]);
  return { events: stale.length, sessions: staleSessions.length };
}

/**
 * Delete raw events past `retentionDays` for a scope, and closed sessions whose last event is
 * past it. Never deletes rollups (only `backfill` does). Idempotent.
 */
export const prune = internalMutation({
  args: { afterScope: v.optional(v.string()), scope: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const schedule = (arguments_: ScopeArguments) =>
      ctx.scheduler.runAfter(0, internal.internal_mutations.prune, arguments_);
    const { afterScope, scope } = args;
    if (scope === undefined) {
      await fanOutScopes(ctx, afterScope, schedule);
      return { deleted: 0 };
    }

    const retentionDays = await readNumber(ctx, {
      fallback: DEFAULT_RETENTION_DAYS,
      key: "retentionDays",
      scope,
    });
    const deleted = await deleteStale(
      ctx,
      scope,
      Date.now() - retentionDays * DAY_MS,
    );
    if (
      deleted.events === MAINTENANCE_CAP ||
      deleted.sessions === MAINTENANCE_CAP
    ) {
      await schedule({ scope });
    }
    return { deleted: deleted.events };
  },
  returns: v.object({ deleted: v.number() }),
});

/** Close one batch of the open sessions of `scope` whose last event is before `cutoff`. */
async function closeIdle(
  ctx: MutationCtx,
  scope: string,
  cutoff: number,
): Promise<number> {
  const stale = await ctx.db
    .query("sessions")
    .withIndex("by_scope_endTs_lastTs", (q) =>
      // An open session has no `endTs`; the index matches it as `undefined`.
      // eslint-disable-next-line unicorn/no-useless-undefined -- Convex's eq() needs the value argument; undefined matches a missing endTs
      q.eq("scope", scope).eq("endTs", undefined).lt("lastTs", cutoff),
    )
    .take(MAINTENANCE_CAP);
  await Promise.all(
    stale.map((session) =>
      ctx.db.patch("sessions", session._id, { endTs: session.lastTs }),
    ),
  );
  return stale.length;
}

/** Close sessions idle past `sessionIdleMs` (set `endTs`). Idempotent. */
export const closeSessions = internalMutation({
  args: { afterScope: v.optional(v.string()), scope: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const schedule = (arguments_: ScopeArguments) =>
      ctx.scheduler.runAfter(
        0,
        internal.internal_mutations.closeSessions,
        arguments_,
      );
    const { afterScope, scope } = args;
    if (scope === undefined) {
      await fanOutScopes(ctx, afterScope, schedule);
      return { closed: 0 };
    }

    const idleMs = await readNumber(ctx, {
      fallback: DEFAULT_SESSION_IDLE_MS,
      key: "sessionIdleMs",
      scope,
    });
    const closed = await closeIdle(ctx, scope, Date.now() - idleMs);
    if (closed === MAINTENANCE_CAP) {
      await schedule({ scope });
    }
    return { closed };
  },
  returns: v.object({ closed: v.number() }),
});

type RollupCell = {
  bucket: number;
  dim: string;
  granularity: Granularity;
  val: string;
};

/** The rollup cells one event adds at one granularity: the total, then each dimension it has. */
function eventCells(
  event: { props: Record<string, Scalar>; ts: number },
  granularity: Granularity,
  dimensions: readonly string[],
): RollupCell[] {
  const bucket = bucketStart(event.ts, granularity);
  return [
    { bucket, dim: TOTAL, granularity, val: TOTAL },
    ...dimensions.flatMap((dim) => {
      const value = event.props[dim];
      return Object.hasOwn(event.props, dim) && value !== undefined
        ? [{ bucket, dim, granularity, val: valueKey(value) }]
        : [];
    }),
  ];
}

/**
 * Count the rollup rows that `events` derive, keyed by `(granularity, bucket, dim, val)`, in the
 * order each key is first seen.
 */
function deriveRollups(
  events: readonly { props: Record<string, Scalar>; ts: number }[],
  dimensions: readonly string[],
  granularities: readonly Granularity[],
): Map<string, RollupCell & { count: number }> {
  const cells = new Map<string, RollupCell & { count: number }>();
  const bump = (cell: RollupCell): void => {
    const k = tupleKey(
      cell.granularity,
      String(cell.bucket),
      cell.dim,
      cell.val,
    );
    const existing = cells.get(k);
    if (existing) existing.count += 1;
    else cells.set(k, { ...cell, count: 1 });
  };
  for (const e of events) {
    for (const granularity of granularities) {
      eventCells(e, granularity, dimensions).forEach(bump);
    }
  }
  return cells;
}

/**
 * Delete the rollup rows of `(scope, name)`, or throw before any write when there are more than
 * `budget` of them.
 */
async function deleteRollups(
  ctx: MutationCtx,
  args: { name: string; scope: string },
  budget: number,
): Promise<void> {
  const existing = await ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_dim_val_bucket", (q) =>
      q.eq("scope", args.scope).eq("name", args.name),
    )
    .take(Math.max(budget, 0) + 1);
  if (existing.length > budget) {
    throw new Error(
      "backfill would read or write too many rollup rows for one mutation; existing rollups were preserved",
    );
  }
  await Promise.all(existing.map((r) => ctx.db.delete("rollups", r._id)));
}

/**
 * Delete the existing rollup rows of `(scope, name)` and insert `cells`, or throw before any write
 * when the reads and writes would pass the caps.
 */
async function replaceRollups(
  ctx: MutationCtx,
  args: { name: string; scope: string },
  derived: {
    cells: Map<string, RollupCell & { count: number }>;
    eventsRead: number;
  },
): Promise<void> {
  const { cells, eventsRead } = derived;
  // Existing rows are read and deleted, new rows inserted: keep both inside the caps.
  await deleteRollups(
    ctx,
    args,
    Math.min(BACKFILL_WRITE_CAP - cells.size, BACKFILL_READ_CAP - eventsRead),
  );
  await Promise.all(
    [...cells.values()].map((cell) =>
      ctx.db.insert("rollups", {
        bucket: cell.bucket,
        count: cell.count,
        dim: cell.dim,
        granularity: cell.granularity,
        name: args.name,
        scope: args.scope,
        val: cell.val,
      }),
    ),
  );
}

/**
 * Re-derive rollups from raw events for a `(scope, name)`. Idempotent: deletes
 * existing rollup rows for the name, then recomputes from the retained raw events.
 * Reads at most `BACKFILL_READ_CAP` documents and writes at most `BACKFILL_WRITE_CAP` rollup rows;
 * when either would be passed it throws before changing anything.
 */
export const backfill = internalMutation({
  args: {
    dimensions: v.array(v.string()),
    granularities: granularitiesValidator,
    name: v.string(),
    scope: v.string(),
  },
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    for (const dim of args.dimensions) assertNonEmpty("dimensions[]", dim);
    // Each distinct dimension or granularity counts once, even when listed again.
    const dimensions = [...new Set(args.dimensions)];
    const grans: readonly Granularity[] =
      args.granularities.length > 0
        ? [...new Set(args.granularities)]
        : ["day"];

    const events = await ctx.db
      .query("events")
      .withIndex("by_scope_name_ts", (q) =>
        q.eq("scope", args.scope).eq("name", args.name),
      )
      .take(BACKFILL_READ_CAP + 1);
    guardBackfillSize(events.length);

    const cells = deriveRollups(events, dimensions, grans);

    await replaceRollups(ctx, args, { cells, eventsRead: events.length });

    return { events: events.length, rows: cells.size };
  },
  returns: v.object({ events: v.number(), rows: v.number() }),
});
