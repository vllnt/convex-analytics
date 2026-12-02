# Client SDK reference

Reference for the main entry `@vllnt/convex-analytics` (`AnalyticsClient` and its types),
`@vllnt/convex-analytics/convex.config`, `@vllnt/convex-analytics/test`, the `ComponentApi` type
and the two component functions the client does not wrap. The web preset is
in [Web Preset](./web-preset.md), the React hooks in [React hooks](./react.md), the REST routes
in [REST API](./api-reference.md).

Source: `src/client/index.ts` and `src/client/types.ts` in the package
(`packages/convex-analytics/src/client/` in the repository).

## AnalyticsClient

```ts
// signature
new AnalyticsClient<TProps extends Props = Props>(component: unknown, config?: AnalyticsConfig)
```

`component` is `components.analytics` (or the name you mounted it under). `TProps` types the
`props` passed to `track`. It is compile-time typing only: validate untrusted input in your
own functions. There is no `propsValidator` option.

The client works with any Convex `ctx` that has `runMutation` (for `track` and `configure`) or
`runQuery` (for the reads): queries, mutations, actions and HTTP actions.

```ts
// convex/client.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";

import { components } from "./_generated/api";

type SignupProps = { plan?: string; country?: string };

export const analytics = new AnalyticsClient<SignupProps>(components.analytics, {
  dimensions: ["plan", "country"],
  granularities: ["hour", "day"],
});
```

### AnalyticsConfig

All options are optional; the defaults work with no config.

| Option          | Type                              | Default     | Applied         | Purpose                                                   |
| --------------- | --------------------------------- | ----------- | --------------- | --------------------------------------------------------- |
| `scope`         | `string`                          | `"default"` | every call      | Partition. Every method also takes `opts.scope`.           |
| `dimensions`    | `string[]`                        | `[]`        | every `track`   | Props keys to roll up on. `[]` counts by event name only. |
| `granularities` | `("minute" \| "hour" \| "day")[]` | `["day"]`   | every `track`   | Rollup bucket sizes. Keep `"day"` (see below).            |
| `retentionDays` | `number`                          | `90`        | via `configure` | Raw-event TTL in days. Rollups are kept unless you run `backfill` (see below). |
| `sampleRate`    | `number`                          | `1`         | every `track`   | Share of events kept, from 0 to 1.                        |
| `sessionIdleMs` | `number`                          | `1800000`   | via `configure` | Idle time before the cron closes a session.               |

`top`, and `metric` with a `range` or `where`, read only `day` rollups: if `granularities`
leaves out `"day"`, they return no rows and a count of 0. `timeseries` reads the granularity
you ask for.

`retentionDays` and `sessionIdleMs` reach the crons only when you call `configure`. Until then
the crons use 90 days and 30 minutes, whatever the constructor says.

Rollups are kept forever unless you run `backfill`: it deletes every rollup row of that name and
rebuilds them only from raw events still retained, so buckets older than `retentionDays` drop to 0.

## Mutations

### track

```ts
// signature
track(ctx, name: string, opts?: TrackOpts<TProps>): Promise<TrackResult>
```

Stores one event: writes the raw event, upserts the session (when `sessionRef` is set) and the
subject (when `subjectRef` is set), increments the total rollup row and one row per declared
dimension present in `props` for each granularity, and increments the lifetime counter. In order:

1. Rate limit: when `sessionRef` is set, a token bucket per `(scope, sessionRef)` refills at
   100 events per minute with capacity 10. Over the limit returns `"dropped"`. The limit is
   fixed. Omitting `sessionRef` skips it.
2. Sampling: when `sampleRate < 1`, the sampled-out share returns `"dropped"`.
3. Dedupe: when `dedupeKey` is set and a retained event in the scope has it, returns
   `"duplicate"`. Pruned events no longer count.
4. Otherwise returns `"tracked"`.

`ts` defaults to the server time. Errors: `EMPTY_STRING`, `STRING_TOO_LONG` (a `scope`, `name`,
ref, `dedupeKey` or `dimensions` entry over 512 characters, counted in Unicode code points),
`INVALID_TIMESTAMP`, `INVALID_SAMPLE_RATE`, `INVALID_PROP_KEY`, `INVALID_PROP_VALUE` (see
[Errors and fixes](../README.md#errors-and-fixes)).

### configure

```ts
// signature
configure(ctx, opts?: { retentionDays?: number; sampleRate?: number; sessionIdleMs?: number; scope?: string }): Promise<void>
```

Stores `retentionDays` and `sessionIdleMs` in the `config` table for the scope, where the
`prune` and `closeSessions` crons read them. An omitted option falls back to the constructor
config; an option missing from both is not written. `sampleRate` is deprecated: stored but
ignored (`track` uses the client's `sampleRate`); it will be removed or applied in a future
major. Errors: `EMPTY_STRING`, `STRING_TOO_LONG` (a `scope` over 512 characters, counted in
Unicode code points), `INVALID_CONFIG`, `INVALID_SAMPLE_RATE`.

## Queries

Reads that a cap can cut short return `truncated: boolean`: `true` means more rows or events
matched than the cap allows, so the result covers only the oldest ones read; narrow the `range`
when you see it. `top` without a range reads by value instead, so a cut keeps the values that
sort first and may undercount the last one; pass a `range`. Exactly reaching a cap is not
flagged. `metric`, `top`, `funnel` and
`retention` wrap their result in an object for this; `distribution` adds the field.

### metric

```ts
// signature
metric(ctx, name: string, opts?: { range?: Range; where?: Where; scope?: string }): Promise<MetricResult>
```

Returns `{ count, truncated }`. Without `range` and `where`: the lifetime counter for
`(scope, name)`, which `prune` and `backfill` never change; it costs the same at any size and
`truncated` is always `false`. With either: the sum of the matching `day` rollup rows, at most
10,000 of them, oldest bucket first (`truncated` is `true` when more match). Range bounds are
rounded down to the start of their UTC day and are inclusive. Errors: `EMPTY_STRING` (`scope`,
`name` or `where.dim`), `INVALID_TIMESTAMP`.

### top

```ts
// signature
top(ctx, name: string, dimension: string, opts?: { range?: Range; limit?: number; scope?: string }): Promise<TopResult>
```

Returns `{ rows, truncated }`: values of `dimension` from `day` rollups, ranked by count.
`limit` defaults to 20 and is capped at 100. `value` is always a string. It reads at most 10,000
rollup rows: without range bounds only that dimension's rows; with a `from` or `to`, every
dimension's rows of the buckets in range, oldest first. `truncated` is `true` when more match. Errors: `EMPTY_STRING` (`scope`, `name` or `dimension`),
`INVALID_TIMESTAMP`, `INVALID_COUNT`.

### timeseries

```ts
// signature
timeseries(ctx, name: string, opts: { granularity: Granularity; range: Range; where?: Where; scope?: string }): Promise<TimeseriesResult>
```

Returns `{ points, truncated }`: counts per bucket, sorted by ascending `bucket` (bucket start
in epoch milliseconds). Only buckets that have events are returned. `range` is required but `{}`
reads all buckets. Reads at most 10,000 rollup rows, one per bucket, oldest first; `truncated`
is `true` when more match. The points returned are then complete, and the newer buckets are
missing: narrow the range or read the rest with a later `range.from`.
Errors: `EMPTY_STRING` (`scope`, `name` or `where.dim`), `INVALID_TIMESTAMP`.

### uniques

```ts
// signature
uniques(ctx, opts: { range: Range; granularity: Granularity; scope?: string }): Promise<UniquesView>
```

Reads subjects whose last event (`lastSeen`) is in the range (default: the 30 days before
`range.to`, which defaults to now). `wau` / `mau` count those last seen within 7 / 30 days
before `range.to`. `trend` puts each subject in the `granularity` bucket of its last event;
`dau` is the rounded mean of the `trend` buckets (a per-hour mean with `"hour"`), over buckets
that have at least one subject. A subject seen again after `range.to` is not counted.

Reads at most 10,000 subjects, newest `lastSeen` first, and returns
`{ dau, wau, mau, trend, truncated }`; `truncated` is `true` when more match. Each subject row is
one distinct subject, so a cut never double-counts, and `wau` / `mau` (windows that end at
`range.to`) stay exact while the cut falls before them. With `truncated: true`, `wau`, `mau` and
each `trend` entry are lower bounds: `trend` buckets older than the oldest subject read are
missing, that oldest bucket may be partial, and `dau` averages only the buckets returned, so it
can be higher or lower than the full value. Narrow the range for exact numbers.
Errors: `EMPTY_STRING` (`scope`), `INVALID_TIMESTAMP`.

### funnel

```ts
// signature
funnel(ctx, steps: string[], opts: { range: Range; scope?: string }): Promise<FunnelResult>
```

Returns `{ steps, truncated }`, one `FunnelStep` per step. Ordered conversion per `subjectRef`: a subject reaches step `n` when it has a step-`n` event at
or after the time it reached step `n - 1`. `rate` is relative to the first step. Needs at least
2 steps (else the plain `Error` `Funnel requires at least 2 steps`). Reads at most 10,000 events
per step and 30,000 in total (each distinct step name is read once and gets an equal share),
oldest first (`truncated` is `true` when a step has more); a repeated step name needs a later
event each time; events without
`subjectRef` are ignored. Default range: the 30 days
before `range.to`. Errors: `EMPTY_STRING` (`scope` or a step), `INVALID_TIMESTAMP`.

### retention

```ts
// signature
retention(ctx, opts: { cohortRange: Range; periods: number; granularity?: Granularity; scope?: string }): Promise<RetentionResult>
```

Returns `{ cohorts, truncated }`. Groups subjects by the bucket of their first event (`granularity` default `"day"`).
`retained[p]` is the share of the cohort whose last event falls in bucket `p + 1` after the
cohort bucket, so a subject counts in one period only. `periods` is capped at 30; at most
10,000 subjects are read, earliest first-seen first (`truncated` is `true` when more match). Default `cohortRange.from`: `periods` buckets before
`cohortRange.to`. Errors: `EMPTY_STRING` (`scope`), `INVALID_TIMESTAMP`, `INVALID_COUNT`.

### distribution

```ts
// signature
distribution(ctx, name: string, measure: string, opts: { buckets: number[]; range?: Range; where?: Where; scope?: string }): Promise<DistributionView>
```

Histogram of the numeric prop `measure`. `buckets` are upper bounds (sorted for you); a value
falls in the first bin whose `upper >= value`, larger values in `overflow`. Non-numeric values
are ignored. `sum / count` is the mean. Reads at most 30,000 raw events in the range, oldest
first, then applies `where`; `truncated` is `true` when more events are in the range. Default `range.from` is 0. Errors: `EMPTY_STRING` (`scope`, `name`,
`measure` or `where.dim`), `INVALID_TIMESTAMP`, `INVALID_BUCKETS`.

### list

```ts
// signature
list(ctx, name: string, paginationOpts: PaginationOpts, opts?: { scope?: string }): Promise<EventPage>
```

One page of raw events for an event name, newest first. `numItems` is clamped to 1,000: a
larger value returns a 1,000-event page (no error), and `continueCursor` continues from there.
Pass `cursor: null` first, then the previous `continueCursor`; walking the pages returns every event once, including events that
share a `ts` across a page edge. A cursor from an earlier version (a bare timestamp) still
works. Errors: `EMPTY_STRING` (`scope` or `name`), `INVALID_COUNT`, `INVALID_CURSOR` (a cursor
that is `""`, blank or not in the form `list` returns).

### session

```ts
// signature
session(ctx, sessionRef: string, opts?: { scope?: string }): Promise<SessionView | null>
```

The session `track` stored for `sessionRef`, or `null` when there is none (never tracked, or
deleted by `prune` once closed and older than `retentionDays`). One indexed read. Errors:
`EMPTY_STRING` (`scope` or `sessionRef`).

### sessions

```ts
// signature
sessions(
  ctx,
  paginationOpts: PaginationOpts,
  opts?: { subjectRef?: string; range?: Range; scope?: string },
): Promise<SessionPage>
```

One page of sessions, newest `startTs` first: every session of the scope, or only those of
`subjectRef`, with `startTs` inside the inclusive `range` when one is given (omitted bounds are
open). `numItems` is clamped to 1,000 like `list`, each call reads at most about twice
`numItems` rows, and walking the pages returns every session once, including sessions that
share a `startTs` across a page edge. Pass `cursor: null` first, then the previous
`continueCursor`, with the same `subjectRef` and `range`. `subjectRef` matches the latest
subject tracked with the session. Errors: `EMPTY_STRING` (`scope` or `subjectRef`),
`INVALID_COUNT`, `INVALID_TIMESTAMP` (`range`), `INVALID_CURSOR` (a cursor that is `""`, blank
or not in the form `sessions` returns).

## Identifying entities

The component stores no host id. An entity you slice by (a puzzle, an org, a device) is a value
in `props` under a dimension you declare; `subjectRef`, `sessionRef`, dimension values and
`dedupeKey` are opaque strings you own.

```ts
// convex/puzzles.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { mutation, query } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics, { dimensions: ["puzzleId"] });

export const play = mutation({
  args: { userId: v.string(), puzzleId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, puzzleId }) => {
    // once per (puzzle, user), even on retries
    await analytics.track(ctx, "play", {
      subjectRef: userId,
      props: { puzzleId },
      dedupeKey: `${puzzleId}:${userId}`,
    });
    return null;
  },
});

export const plays = query({
  args: { puzzleId: v.string() },
  returns: v.object({
    one: v.number(),
    lastThirty: v.array(v.object({ value: v.string(), count: v.number() })),
  }),
  handler: async (ctx, { puzzleId }) => ({
    one: (await analytics.metric(ctx, "play", { where: { dim: "puzzleId", val: puzzleId } })).count,
    lastThirty: (await analytics.top(ctx, "play", "puzzleId", { limit: 30 })).rows,
  }),
});
```

## Types

### Scalar

```ts
// signature
type Scalar = string | number | boolean | null;
```

### Props

```ts
// signature
type Props = Record<string, Scalar>;
```

### Granularity

```ts
// signature
type Granularity = "minute" | "hour" | "day";
```

### Range

```ts
// signature
interface Range { from?: number; to?: number } // epoch milliseconds
```

### Where

```ts
// signature
interface Where { dim: string; val: Scalar } // one dimension equals one value
```

### TrackOpts

```ts
// signature
interface TrackOpts<TProps extends Props = Props> {
  subjectRef?: string;
  sessionRef?: string;
  props?: TProps;
  ts?: number;
  scope?: string;
  dedupeKey?: string;
}
```

### TrackResult

```ts
// signature
type TrackResult = "tracked" | "dropped" | "duplicate";
```

### MetricResult

```ts
// signature
interface MetricResult { count: number; truncated: boolean }
```

### TopRow

```ts
// signature
interface TopRow { value: string; count: number }
```

### TopResult

```ts
// signature
interface TopResult { rows: TopRow[]; truncated: boolean }
```

### TimeseriesPoint

```ts
// signature
interface TimeseriesPoint { bucket: number; count: number }
```

### TimeseriesResult

Result of `timeseries`. `truncated` is `true` when the 10,000-row cap left out newer buckets.

```ts
// signature
interface TimeseriesResult { points: TimeseriesPoint[]; truncated: boolean }
```

### UniquesView

```ts
// signature
interface UniquesView { dau: number; wau: number; mau: number; trend: Array<{ bucket: number; uniques: number }>; truncated: boolean }
```

### FunnelStep

```ts
// signature
interface FunnelStep { name: string; count: number; rate: number }
```

### FunnelResult

```ts
// signature
interface FunnelResult { steps: FunnelStep[]; truncated: boolean }
```

### RetentionCohort

```ts
// signature
interface RetentionCohort { cohort: number; size: number; retained: number[] }
```

### RetentionResult

```ts
// signature
interface RetentionResult { cohorts: RetentionCohort[]; truncated: boolean }
```

### DistributionBin

```ts
// signature
interface DistributionBin { upper: number; count: number }
```

### DistributionView

```ts
// signature
interface DistributionView { bins: DistributionBin[]; overflow: number; count: number; sum: number; truncated: boolean }
```

### PaginationOpts

```ts
// signature
interface PaginationOpts { numItems: number; cursor: string | null }
```

### EventPage

```ts
// signature
interface EventPage { page: EventView[]; isDone: boolean; continueCursor: string }
```

### SessionPage

```ts
// signature
interface SessionPage { page: SessionView[]; isDone: boolean; continueCursor: string }
```

### SessionView

```ts
// signature
interface SessionView {
  scope: string;
  sessionRef: string;
  subjectRef?: string;
  startTs: number;
  lastTs: number;
  endTs?: number;
  eventCount: number;
}
```

`startTs` is the `ts` of the session's first tracked event and `lastTs` the latest `ts`.
`endTs` is set (to `lastTs`) once the close-sessions cron closed the idle session, and absent
while it is open; a later event reopens it. `subjectRef` is the latest one tracked with the
session.

### EventView

```ts
// signature
interface EventView {
  _id: string;
  _creationTime: number;
  scope: string;
  name: string;
  subjectRef?: string;
  sessionRef?: string;
  props: Props;
  ts: number;
  seq: number; // events the session had before this one; 0 without sessionRef
  dedupeKey?: string;
}
```

## Other entry points

### convex.config default export

`@vllnt/convex-analytics/convex.config` exports the component definition (named
`"analytics"`). It mounts two child components: `@convex-dev/sharded-counter` and
`@convex-dev/rate-limiter`. Mount it once per partition set;
pass `{ name }` to mount it twice and `{ httpPrefix }` to expose the [REST API](./api-reference.md).

```ts
// convex/convex.config.ts
import analytics from "@vllnt/convex-analytics/convex.config";
import { defineApp } from "convex/server";

const app = defineApp();
app.use(analytics);
export default app;
```

### convex.config.js default export

`@vllnt/convex-analytics/convex.config.js` resolves to the same files as
`@vllnt/convex-analytics/convex.config`, so it exports the same component definition. Use
whichever specifier your tooling expects.

### ComponentApi

```ts
// signature
import type { ComponentApi } from "@vllnt/convex-analytics/_generated/component.js";
```

Type-only entry, generated by Convex codegen: the shape of `components.analytics`, with
`mutations` (`configSet`, `configure`, `track`) and `queries` (`configGet`, `distribution`,
`funnel`, `list`, `metric`, `retention`, `timeseries`, `top`, `uniques`). Use it to type a
helper that takes the mounted component.

### register

```ts
// signature
register(t: TestConvex<SchemaDefinition<GenericSchema, boolean>>, name?: string): void
```

From `@vllnt/convex-analytics/test`. Registers the component with a `convex-test` instance under
`name` (default `"analytics"`) and its child components under `<name>/shardedCounter` and
`<name>/rateLimiter`. The entry is TypeScript source that uses
`import.meta.glob`, so run it under Vitest. See the README [Testing](../README.md#testing) section.

### test default export

The default export of `@vllnt/convex-analytics/test` is `{ register, schema, modules }`:
`schema` and `modules` let you call `t.registerComponent` yourself.

## Component functions

The client wraps every component function except these two. Call them on the mounted
component from your own functions.

### configSet

```ts
// signature
ctx.runMutation(components.analytics.mutations.configSet, { scope: string, key: string, value: string }): Promise<null>
```

Creates or replaces the config value at `(scope, key)` and registers the scope. Store REST keys
as `key: "apiKeys"` with `value: JSON.stringify(["key"])`. For the keys `configure` owns
(`retentionDays`, `sessionIdleMs`, `sampleRate`) it accepts only values `configure` accepts.
Errors: `EMPTY_STRING` for an empty `scope` or `key`; `STRING_TOO_LONG` for a `scope` or `key`
over 512 characters (Unicode code points); `INVALID_CONFIG` when `retentionDays` or
`sessionIdleMs` is not a positive finite number, or `sampleRate` is not a number from 0 to 1.

### configGet

```ts
// signature
ctx.runQuery(components.analytics.queries.configGet, { scope: string, key: string }): Promise<string | null>
```

Returns the stored string at `(scope, key)`, or `null` when there is none. Values written by
`configure` are stringified numbers (for example `"30"`). It returns `apiKeys` too, so do not
expose it through a public query.
