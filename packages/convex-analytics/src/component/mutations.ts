import { mutation } from "./_generated/server.js";
import type { MutationCtx } from "./_generated/server.js";
import { components } from "./_generated/api.js";
import { v } from "convex/values";
import { ShardedCounter } from "@convex-dev/sharded-counter";
import { RateLimiter, MINUTE } from "@convex-dev/rate-limiter";
import {
  propsValidator,
  granularitiesValidator,
  assertProps,
  assertFiniteTs,
  assertNonEmpty,
  assertRefLength,
  assertSampleRate,
  assertPositiveConfig,
  assertConfigValue,
} from "./validators.js";
import { bucketStart, tupleKey, valKey } from "../shared.js";
import type { Granularity, Scalar } from "../shared.js";

const counter = new ShardedCounter(components.shardedCounter as never, {
  defaultShards: 16,
});
const rateLimiter = new RateLimiter(components.rateLimiter as never, {
  trackEvent: {
    kind: "token bucket",
    rate: 100,
    period: MINUTE,
    capacity: 10,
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

/** Increment one rollup row `(scope,name,gran,bucket,dim,val)` by 1, inserting if absent. */
async function bumpRollup(
  ctx: MutationCtx,
  scope: string,
  name: string,
  granularity: Granularity,
  bucket: number,
  dim: string,
  val: string,
): Promise<void> {
  const existing = await ctx.db
    .query("rollups")
    .withIndex("by_scope_name_gran_bucket_dim", (q) =>
      q
        .eq("scope", scope)
        .eq("name", name)
        .eq("granularity", granularity)
        .eq("bucket", bucket)
        .eq("dim", dim)
        .eq("val", val),
    )
    .unique();
  if (existing) {
    await ctx.db.patch("rollups", existing._id, { count: existing.count + 1 });
  } else {
    await ctx.db.insert("rollups", {
      scope,
      name,
      granularity,
      bucket,
      dim,
      val,
      count: 1,
    });
  }
}

/** A string a write stores in an index key: not empty, at most 512 characters. */
function assertWriteRef(field: string, value: string | undefined): void {
  assertNonEmpty(field, value);
  assertRefLength(field, value);
}

export const track = mutation({
  args: {
    scope: v.string(),
    name: v.string(),
    subjectRef: v.optional(v.string()),
    sessionRef: v.optional(v.string()),
    props: v.optional(propsValidator),
    ts: v.optional(v.number()),
    dedupeKey: v.optional(v.string()),
    dimensions: v.array(v.string()),
    granularities: granularitiesValidator,
    sampleRate: v.optional(v.number()),
  },
  returns: v.union(v.literal("tracked"), v.literal("dropped"), v.literal("duplicate")),
  handler: async (ctx, args) => {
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

    const now = Date.now();
    const scope = args.scope;
    const ts = args.ts ?? now;
    // Each distinct dimension / granularity counts once, however often it is listed.
    const dimensions = [...new Set(args.dimensions)];
    const grans: readonly Granularity[] =
      args.granularities.length > 0 ? [...new Set(args.granularities)] : ["day"];

    if (args.sessionRef !== undefined) {
      const rl = await rateLimiter.limit(ctx, "trackEvent", {
        key: tupleKey(scope, args.sessionRef),
      });
      if (!rl.ok) {
        return "dropped";
      }
    }

    const sampleRate = args.sampleRate ?? 1;
    if (sampleRate < 1 && Math.random() >= sampleRate) {
      return "dropped";
    }

    if (args.dedupeKey !== undefined) {
      const dupe = await ctx.db
        .query("events")
        .withIndex("by_dedupe", (q) =>
          q.eq("scope", scope).eq("dedupeKey", args.dedupeKey),
        )
        .first();
      if (dupe) {
        return "duplicate";
      }
    }

    let sessionDoc = null;
    if (args.sessionRef !== undefined) {
      sessionDoc = await ctx.db
        .query("sessions")
        .withIndex("by_scope_session", (q) =>
          q.eq("scope", scope).eq("sessionRef", args.sessionRef!),
        )
        .unique();
    }
    const seq = sessionDoc ? sessionDoc.eventCount : 0;

    await ensureScope(ctx, scope);

    await ctx.db.insert("events", {
      scope,
      name: args.name,
      subjectRef: args.subjectRef,
      sessionRef: args.sessionRef,
      props,
      ts,
      seq,
      dedupeKey: args.dedupeKey,
    });

    if (args.sessionRef !== undefined) {
      if (sessionDoc) {
        await ctx.db.patch("sessions", sessionDoc._id, {
          lastTs: Math.max(ts, sessionDoc.lastTs),
          endTs: undefined,
          eventCount: sessionDoc.eventCount + 1,
          subjectRef: args.subjectRef ?? sessionDoc.subjectRef,
        });
      } else {
        await ctx.db.insert("sessions", {
          scope,
          sessionRef: args.sessionRef,
          subjectRef: args.subjectRef,
          startTs: ts,
          lastTs: ts,
          eventCount: 1,
        });
      }
    }

    if (args.subjectRef !== undefined) {
      const subject = await ctx.db
        .query("subjects")
        .withIndex("by_scope_subject", (q) =>
          q.eq("scope", scope).eq("subjectRef", args.subjectRef!),
        )
        .unique();
      if (subject) {
        await ctx.db.patch("subjects", subject._id, {
          lastSeen: ts > subject.lastSeen ? ts : subject.lastSeen,
          firstSeen: ts < subject.firstSeen ? ts : subject.firstSeen,
          eventCount: subject.eventCount + 1,
        });
      } else {
        await ctx.db.insert("subjects", {
          scope,
          subjectRef: args.subjectRef,
          firstSeen: ts,
          lastSeen: ts,
          eventCount: 1,
        });
      }
    }

    for (const granularity of grans) {
      const bucket = bucketStart(ts, granularity);
      await bumpRollup(ctx, scope, args.name, granularity, bucket, TOTAL, TOTAL);
      for (const dim of dimensions) {
        if (Object.hasOwn(props, dim)) {
          await bumpRollup(
            ctx,
            scope,
            args.name,
            granularity,
            bucket,
            dim,
            valKey(props[dim]!),
          );
        }
      }
    }

    await counter.add(ctx, tupleKey(scope, args.name));

    return "tracked";
  },
});

/** Insert-or-patch a single `(scope, key)` config row. */
async function upsertConfig(
  ctx: MutationCtx,
  scope: string,
  key: string,
  value: string,
): Promise<void> {
  const existing = await ctx.db
    .query("config")
    .withIndex("by_scope_key", (q) => q.eq("scope", scope).eq("key", key))
    .unique();
  if (existing) {
    await ctx.db.patch("config", existing._id, { value });
  } else {
    await ctx.db.insert("config", { scope, key, value });
  }
}

export const configSet = mutation({
  args: { scope: v.string(), key: v.string(), value: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertWriteRef("scope", args.scope);
    assertWriteRef("key", args.key);
    assertConfigValue(args.key, args.value);
    await ensureScope(ctx, args.scope);
    await upsertConfig(ctx, args.scope, args.key, args.value);
    return null;
  },
});

export const configure = mutation({
  args: {
    scope: v.string(),
    retentionDays: v.optional(v.number()),
    // Deprecated: stored but ignored; will be removed or applied in a future major.
    sampleRate: v.optional(v.number()),
    sessionIdleMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertWriteRef("scope", args.scope);
    assertSampleRate(args.sampleRate);
    assertPositiveConfig("retentionDays", args.retentionDays);
    assertPositiveConfig("sessionIdleMs", args.sessionIdleMs);
    await ensureScope(ctx, args.scope);
    const entries: Array<[string, string]> = [];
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
      entries.map(([key, value]) => upsertConfig(ctx, args.scope, key, value)),
    );
    return null;
  },
});
