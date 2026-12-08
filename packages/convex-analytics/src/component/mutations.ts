import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ShardedCounter } from "@convex-dev/sharded-counter";
import { type ObjectType, v } from "convex/values";

import type { Granularity, Scalar } from "../shared.js";
import { bucketStart, tupleKey, valueKey } from "../shared.js";

import { components } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx } from "./_generated/server.js";
import { mutation } from "./_generated/server.js";
import {
  assertConfigValue,
  assertFiniteTs,
  assertNonEmpty,
  assertPositiveConfig,
  assertProps,
  assertRefLength,
  assertSampleRate,
  granularitiesValidator,
  propsValidator,
} from "./validators.js";

const counter = new ShardedCounter(components.shardedCounter, {
  defaultShards: 16,
});
const rateLimiter = new RateLimiter(components.rateLimiter, {
  trackEvent: {
    capacity: 10,
    kind: "token bucket",
    period: MINUTE,
    rate: 100,
  },
});

const TOTAL = "";

async function ensureScope(ctx: MutationCtx, scope: string): Promise<void> {
  const existing = await ctx.db
    .query("scopes")
    .withIndex("by_scope", (q) => q.eq("scope", scope))
    .unique();
  if (existing === null) {
    await ctx.db.insert("scopes", { scope });
  }
}

/** One rollup row key `(scope, name, granularity, bucket, dim, val)`. */
type RollupKey = {
  bucket: number;
  dim: string;
  granularity: Granularity;
  name: string;
  scope: string;
  val: string;
};

/** Increment one rollup row `(scope,name,gran,bucket,dim,val)` by 1, inserting if absent. */
async function bumpRollup(ctx: MutationCtx, key: RollupKey): Promise<void> {
  const existing = await ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_bucket_dim", (q) =>
      q
        .eq("scope", key.scope)
        .eq("name", key.name)
        .eq("granularity", key.granularity)
        .eq("bucket", key.bucket)
        .eq("dim", key.dim)
        .eq("val", key.val),
    )
    .unique();
  await (existing
    ? ctx.db.patch("rollups", existing._id, { count: existing.count + 1 })
    : ctx.db.insert("rollups", { ...key, count: 1 }));
}

/** A string a write stores in an index key: not empty, at most 512 characters. */
function assertWriteRef(field: string, value: string | undefined): void {
  assertNonEmpty(field, value);
  assertRefLength(field, value);
}

const trackArguments = {
  dedupeKey: v.optional(v.string()),
  dimensions: v.array(v.string()),
  granularities: granularitiesValidator,
  name: v.string(),
  props: v.optional(propsValidator),
  sampleRate: v.optional(v.number()),
  scope: v.string(),
  sessionRef: v.optional(v.string()),
  subjectRef: v.optional(v.string()),
  ts: v.optional(v.number()),
};

type TrackArguments = ObjectType<typeof trackArguments>;

/** Check every `track` argument, in order, and return the props to store. */
function assertTrackArguments(args: TrackArguments): Record<string, Scalar> {
  assertWriteRef("scope", args.scope);
  assertWriteRef("name", args.name);
  assertWriteRef("subjectRef", args.subjectRef);
  assertWriteRef("sessionRef", args.sessionRef);
  assertWriteRef("dedupeKey", args.dedupeKey);
  for (const dim of args.dimensions) assertWriteRef("dimensions[]", dim);
  assertFiniteTs("ts", args.ts);
  assertSampleRate(args.sampleRate);
  const props: Record<string, Scalar> = args.props ?? {};
  assertProps(props);
  return props;
}

/**
 * Whether `track` drops the event before writing: the session's rate limit is used up, or the
 * event falls outside `sampleRate`.
 */
async function isDropped(
  ctx: MutationCtx,
  args: TrackArguments,
): Promise<boolean> {
  if (args.sessionRef !== undefined) {
    const limit = await rateLimiter.limit(ctx, "trackEvent", {
      key: tupleKey(args.scope, args.sessionRef),
    });
    if (!limit.ok) return true;
  }
  const sampleRate = args.sampleRate ?? 1;
  return sampleRate < 1 && Math.random() >= sampleRate;
}

/** Whether an event with `dedupeKey` is already stored in `scope`. */
async function isDuplicate(
  ctx: MutationCtx,
  scope: string,
  dedupeKey: string | undefined,
): Promise<boolean> {
  if (dedupeKey === undefined) return false;
  const dupe = await ctx.db
    .query("events")
    .withIndex("by_dedupe", (q) =>
      q.eq("scope", scope).eq("dedupeKey", dedupeKey),
    )
    .first();
  return dupe !== null;
}

/** The stored session row of `sessionRef`, or null when there is none. */
async function findSession(
  ctx: MutationCtx,
  scope: string,
  sessionRef: string | undefined,
): Promise<Doc<"sessions"> | null> {
  if (sessionRef === undefined) return null;
  return await ctx.db
    .query("sessions")
    .withIndex("by_scope_session", (q) =>
      q.eq("scope", scope).eq("sessionRef", sessionRef),
    )
    .unique();
}

/** The optional refs of an event, each set only when given. */
function optionalReferences(args: TrackArguments) {
  return {
    ...(args.dedupeKey === undefined ? {} : { dedupeKey: args.dedupeKey }),
    ...(args.sessionRef === undefined ? {} : { sessionRef: args.sessionRef }),
    ...(args.subjectRef === undefined ? {} : { subjectRef: args.subjectRef }),
  };
}

/** Start the session of an event, or reopen and extend the stored one. */
async function recordSession(
  ctx: MutationCtx,
  stored: Doc<"sessions"> | null,
  event: { scope: string; sessionRef: string; subjectRef?: string; ts: number },
): Promise<void> {
  const { scope, sessionRef, subjectRef, ts } = event;
  await (stored
    ? ctx.db.patch("sessions", stored._id, {
        endTs: undefined,
        eventCount: stored.eventCount + 1,
        lastTs: Math.max(ts, stored.lastTs),
        subjectRef: subjectRef ?? stored.subjectRef,
      })
    : ctx.db.insert("sessions", {
        eventCount: 1,
        lastTs: ts,
        scope,
        sessionRef,
        startTs: ts,
        ...(subjectRef === undefined ? {} : { subjectRef }),
      }));
}

/** Add an event to its subject's first-seen, last-seen and count, creating the subject. */
async function recordSubject(
  ctx: MutationCtx,
  event: { scope: string; subjectRef: string; ts: number },
): Promise<void> {
  const { scope, subjectRef, ts } = event;
  const subject = await ctx.db
    .query("subjects")
    .withIndex("by_scope_subject", (q) =>
      q.eq("scope", scope).eq("subjectRef", subjectRef),
    )
    .unique();
  await (subject
    ? ctx.db.patch("subjects", subject._id, {
        eventCount: subject.eventCount + 1,
        firstSeen: ts < subject.firstSeen ? ts : subject.firstSeen,
        lastSeen: ts > subject.lastSeen ? ts : subject.lastSeen,
      })
    : ctx.db.insert("subjects", {
        eventCount: 1,
        firstSeen: ts,
        lastSeen: ts,
        scope,
        subjectRef,
      }));
}

/** Bump the total and each listed dimension's rollup row, per granularity, in order. */
async function bumpRollups(
  ctx: MutationCtx,
  args: TrackArguments,
  event: { props: Record<string, Scalar>; ts: number },
): Promise<void> {
  const { props, ts } = event;
  // Each distinct dimension or granularity counts once, even when listed again.
  const dimensions = [...new Set(args.dimensions)];
  const grans: readonly Granularity[] =
    args.granularities.length > 0 ? [...new Set(args.granularities)] : ["day"];
  for (const granularity of grans) {
    const cell = {
      bucket: bucketStart(ts, granularity),
      granularity,
      name: args.name,
      scope: args.scope,
    };
    await bumpRollup(ctx, { ...cell, dim: TOTAL, val: TOTAL });
    for (const dim of dimensions) {
      const value = props[dim];
      if (Object.hasOwn(props, dim) && value !== undefined) {
        await bumpRollup(ctx, { ...cell, dim, val: valueKey(value) });
      }
    }
  }
}

export const track = mutation({
  args: trackArguments,
  handler: async (ctx, args) => {
    const props = assertTrackArguments(args);
    const { dedupeKey, name, scope, sessionRef, subjectRef } = args;
    const ts = args.ts ?? Date.now();

    if (await isDropped(ctx, args)) return "dropped";
    if (await isDuplicate(ctx, scope, dedupeKey)) return "duplicate";

    const sessionDocument = await findSession(ctx, scope, sessionRef);
    await ensureScope(ctx, scope);
    const seq = sessionDocument?.eventCount ?? 0;
    const event = { name, props, scope, seq, ts };
    await ctx.db.insert("events", { ...event, ...optionalReferences(args) });
    if (sessionRef !== undefined) {
      await recordSession(ctx, sessionDocument, {
        scope,
        sessionRef,
        ts,
        ...(subjectRef === undefined ? {} : { subjectRef }),
      });
    }
    if (subjectRef !== undefined) {
      await recordSubject(ctx, { scope, subjectRef, ts });
    }
    await bumpRollups(ctx, args, { props, ts });
    await counter.add(ctx, tupleKey(scope, name));
    return "tracked";
  },
  returns: v.union(
    v.literal("tracked"),
    v.literal("dropped"),
    v.literal("duplicate"),
  ),
});

/** Insert-or-patch a single `(scope, key)` config row. */
async function upsertConfig(
  ctx: MutationCtx,
  row: { key: string; scope: string; value: string },
): Promise<void> {
  const { key, scope, value } = row;
  const existing = await ctx.db
    .query("config")
    .withIndex("by_scope_key", (q) => q.eq("scope", scope).eq("key", key))
    .unique();
  await (existing
    ? ctx.db.patch("config", existing._id, { value })
    : ctx.db.insert("config", { key, scope, value }));
}

export const configSet = mutation({
  args: { key: v.string(), scope: v.string(), value: v.string() },
  handler: async (ctx, args) => {
    assertWriteRef("scope", args.scope);
    assertWriteRef("key", args.key);
    assertConfigValue(args.key, args.value);
    await ensureScope(ctx, args.scope);
    await upsertConfig(ctx, args);
    return null;
  },
  returns: v.null(),
});

export const configure = mutation({
  args: {
    retentionDays: v.optional(v.number()),
    // Deprecated: stored but ignored; will be removed or applied in a future major.
    sampleRate: v.optional(v.number()),
    scope: v.string(),
    sessionIdleMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    assertWriteRef("scope", args.scope);
    assertSampleRate(args.sampleRate);
    assertPositiveConfig("retentionDays", args.retentionDays);
    assertPositiveConfig("sessionIdleMs", args.sessionIdleMs);
    await ensureScope(ctx, args.scope);
    const entries: [string, string][] = [];
    if (args.retentionDays !== undefined) {
      entries.push(["retentionDays", String(args.retentionDays)]);
    }
    if (args.sampleRate !== undefined) {
      entries.push(["sampleRate", String(args.sampleRate)]);
    }
    if (args.sessionIdleMs !== undefined) {
      entries.push(["sessionIdleMs", String(args.sessionIdleMs)]);
    }
    await Promise.all(
      entries.map(([key, value]) =>
        upsertConfig(ctx, { key, scope: args.scope, value }),
      ),
    );
    return null;
  },
  returns: v.null(),
});
