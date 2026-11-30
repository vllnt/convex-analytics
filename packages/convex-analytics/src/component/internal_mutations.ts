import { internal } from "./_generated/api.js";
import { internalMutation } from "./_generated/server.js";
import type { MutationCtx } from "./_generated/server.js";
import { v } from "convex/values";
import { assertNonEmpty, granularitiesValidator } from "./validators.js";
import { bucketStart, tupleKey, valKey } from "../shared.js";
import type { Granularity } from "../shared.js";

const MAINTENANCE_CAP = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_SESSION_IDLE_MS = 30 * 60 * 1000;
const TOTAL = "";
/**
 * Most documents one `backfill` reads (events, then existing rollup rows), below Convex's
 * 32,000-document read limit.
 */
const BACKFILL_READ_CAP = 30000;
/** Most rollup rows one `backfill` deletes and inserts, below Convex's 16,000-document write limit. */
const BACKFILL_WRITE_CAP = 15000;

export function guardBackfillSize(eventCount: number): void {
  if (eventCount > BACKFILL_READ_CAP) {
    throw new Error("backfill requires at most 30000 retained events; existing rollups were preserved");
  }
}

/**
 * Read a positive numeric config value for a scope, falling back to the default. A stored value
 * that is not a finite positive number (for example `"0"` written before `configSet` checked it)
 * is ignored, so it can never move the prune cutoff to now or later.
 */
async function readNumber(
  ctx: MutationCtx,
  scope: string,
  key: string,
  fallback: number,
): Promise<number> {
  const entry = await ctx.db
    .query("config")
    .withIndex("by_scope_key", (q) => q.eq("scope", scope).eq("key", key))
    .unique();
  if (!entry) return fallback;
  const n = Number(entry.value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const SCOPE_BATCH = 100;

/**
 * Delete raw events past `retentionDays` for a scope, and closed sessions whose last event is
 * past it. Never deletes rollups (only `backfill` does). Idempotent.
 */
export const prune = internalMutation({
  args: { scope: v.optional(v.string()), afterScope: v.optional(v.string()) },
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx, args) => {
    if (args.scope === undefined) {
      const scopes = await ctx.db
        .query("scopes")
        .withIndex("by_scope", (q) =>
          args.afterScope === undefined ? q : q.gt("scope", args.afterScope),
        )
        .take(SCOPE_BATCH);
      await Promise.all(
        scopes.map((row) =>
          ctx.scheduler.runAfter(0, internal.internal_mutations.prune, {
            scope: row.scope,
          }),
        ),
      );
      if (scopes.length === SCOPE_BATCH) {
        await ctx.scheduler.runAfter(0, internal.internal_mutations.prune, {
          afterScope: scopes[scopes.length - 1]!.scope,
        });
      }
      return { deleted: 0 };
    }

    const retentionDays = await readNumber(
      ctx,
      args.scope,
      "retentionDays",
      DEFAULT_RETENTION_DAYS,
    );
    const cutoff = Date.now() - retentionDays * DAY_MS;
    const stale = await ctx.db
      .query("events")
      .withIndex("by_scope_ts", (q) => q.eq("scope", args.scope!).lt("ts", cutoff))
      .take(MAINTENANCE_CAP);
    // A closed session has `endTs === lastTs` (closeSessions sets it; track reopens it).
    const staleSessions = await ctx.db
      .query("sessions")
      .withIndex("by_scope_endTs_lastTs", (q) =>
        q.eq("scope", args.scope!).gte("endTs", -Infinity).lt("endTs", cutoff),
      )
      .take(MAINTENANCE_CAP);
    await Promise.all([
      ...stale.map((event) => ctx.db.delete("events", event._id)),
      ...staleSessions.map((session) => ctx.db.delete("sessions", session._id)),
    ]);
    if (stale.length === MAINTENANCE_CAP || staleSessions.length === MAINTENANCE_CAP) {
      await ctx.scheduler.runAfter(0, internal.internal_mutations.prune, {
        scope: args.scope,
      });
    }
    return { deleted: stale.length };
  },
});

/** Close sessions idle past `sessionIdleMs` (set `endTs`). Idempotent. */
export const closeSessions = internalMutation({
  args: { scope: v.optional(v.string()), afterScope: v.optional(v.string()) },
  returns: v.object({ closed: v.number() }),
  handler: async (ctx, args) => {
    if (args.scope === undefined) {
      const scopes = await ctx.db
        .query("scopes")
        .withIndex("by_scope", (q) =>
          args.afterScope === undefined ? q : q.gt("scope", args.afterScope),
        )
        .take(SCOPE_BATCH);
      await Promise.all(
        scopes.map((row) =>
          ctx.scheduler.runAfter(0, internal.internal_mutations.closeSessions, {
            scope: row.scope,
          }),
        ),
      );
      if (scopes.length === SCOPE_BATCH) {
        await ctx.scheduler.runAfter(0, internal.internal_mutations.closeSessions, {
          afterScope: scopes[scopes.length - 1]!.scope,
        });
      }
      return { closed: 0 };
    }

    const idleMs = await readNumber(
      ctx,
      args.scope,
      "sessionIdleMs",
      DEFAULT_SESSION_IDLE_MS,
    );
    const cutoff = Date.now() - idleMs;
    const stale = await ctx.db
      .query("sessions")
      .withIndex("by_scope_endTs_lastTs", (q) =>
        q.eq("scope", args.scope!).eq("endTs", undefined).lt("lastTs", cutoff),
      )
      .take(MAINTENANCE_CAP);
    await Promise.all(
      stale.map((session) =>
        ctx.db.patch("sessions", session._id, { endTs: session.lastTs }),
      ),
    );
    if (stale.length === MAINTENANCE_CAP) {
      await ctx.scheduler.runAfter(0, internal.internal_mutations.closeSessions, {
        scope: args.scope,
      });
    }
    return { closed: stale.length };
  },
});

/**
 * Re-derive rollups from raw events for a `(scope, name)`. Idempotent: deletes
 * existing rollup rows for the name, then recomputes from the retained raw events.
 * Reads at most `BACKFILL_READ_CAP` documents and writes at most `BACKFILL_WRITE_CAP` rollup rows;
 * when either would be passed it throws before changing anything.
 */
export const backfill = internalMutation({
  args: {
    scope: v.string(),
    name: v.string(),
    dimensions: v.array(v.string()),
    granularities: granularitiesValidator,
  },
  returns: v.object({ events: v.number(), rows: v.number() }),
  handler: async (ctx, args) => {
    assertNonEmpty("scope", args.scope);
    assertNonEmpty("name", args.name);
    for (const dim of args.dimensions) assertNonEmpty("dimensions[]", dim);
    // Each distinct dimension / granularity counts once, however often it is listed.
    const dimensions = [...new Set(args.dimensions)];
    const grans: readonly Granularity[] =
      args.granularities.length > 0 ? [...new Set(args.granularities)] : ["day"];

    const events = await ctx.db
      .query("events")
      .withIndex("by_scope_name_ts", (q) =>
        q.eq("scope", args.scope).eq("name", args.name),
      )
      .take(BACKFILL_READ_CAP + 1);
    guardBackfillSize(events.length);

    const counts = new Map<string, number>();
    const meta = new Map<
      string,
      { gran: Granularity; bucket: number; dim: string; val: string }
    >();
    const bump = (gran: Granularity, bucket: number, dim: string, val: string): void => {
      const k = tupleKey(gran, String(bucket), dim, val);
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (!meta.has(k)) meta.set(k, { gran, bucket, dim, val });
    };

    for (const e of events) {
      for (const gran of grans) {
        const bucket = bucketStart(e.ts, gran);
        bump(gran, bucket, TOTAL, TOTAL);
        for (const dim of dimensions) {
          if (Object.hasOwn(e.props, dim)) {
            bump(gran, bucket, dim, valKey(e.props[dim]!));
          }
        }
      }
    }

    // Existing rows are read and deleted, new rows inserted: keep both inside the caps.
    const budget = Math.min(
      BACKFILL_WRITE_CAP - counts.size,
      BACKFILL_READ_CAP - events.length,
    );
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

    await Promise.all(
      [...counts].map(([k, count]) => {
        const m = meta.get(k)!;
        return ctx.db.insert("rollups", {
          scope: args.scope,
          name: args.name,
          granularity: m.gran,
          bucket: m.bucket,
          dim: m.dim,
          val: m.val,
          count,
        });
      }),
    );

    return { events: events.length, rows: counts.size };
  },
});
