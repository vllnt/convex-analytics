# @vllnt/convex-analytics

TypeScript Convex component for event analytics: track events, roll up counts on write, and query metrics, breakdowns, time series, funnels and retention.

![Analytics — @vllnt/convex-analytics](https://raw.githubusercontent.com/vllnt/convex-analytics/main/.github/assets/thumbnail.png)

## For coding agents

Docs for the installed version are in `node_modules/@vllnt/convex-analytics/`: `docs/`, `llms.txt`, `CHANGELOG.md` and the TypeScript `src/`.
Every signature is in [docs/client-sdk.md](docs/client-sdk.md), [docs/web-preset.md](docs/web-preset.md) (`./web`) and [docs/react.md](docs/react.md) (`./react`); every error is in [Errors and fixes](#errors-and-fixes).

## When to use

- Use it when a Convex app needs event counts, breakdowns and time series that its own queries read reactively.
- Use it when you know the props you slice by up front, so counts can be rolled up as each event is written.
- Use it when you also need funnels, retention cohorts, distinct-subject counts or histograms over retained raw events.
- Do not use it when you need cookie-consent state and consent-gated tracking in a React app: use [`@vllnt/analytics`](https://oss.vllnt.com/packages/analytics).
- Do not use it when you need a per-subject activity feed read back event by event: use [`@vllnt/convex-events`](https://oss.vllnt.com/packages/convex-events).
- Do not use it when you need A/B variant assignment with exposure tracking: use [`@vllnt/convex-experiments`](https://oss.vllnt.com/packages/convex-experiments).

## Install

```bash
npm install @vllnt/convex-analytics
```

This installs the latest stable release; `@canary` follows `main`.

## Quick start

```ts
// convex/convex.config.ts
import analytics from "@vllnt/convex-analytics/convex.config";
import { defineApp } from "convex/server";

const app = defineApp();
app.use(analytics);
export default app;
```

```ts
// convex/analytics.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { mutation, query } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics, {
  dimensions: ["plan"], // props keys to roll up on
});

export const signup = mutation({
  args: { userId: v.string(), plan: v.string() },
  returns: v.union(v.literal("tracked"), v.literal("dropped"), v.literal("duplicate")),
  handler: async (ctx, { userId, plan }) =>
    await analytics.track(ctx, "signup", { subjectRef: userId, props: { plan } }),
});

export const signupsByPlan = query({
  args: {},
  returns: v.array(v.object({ value: v.string(), count: v.number() })),
  handler: async (ctx) => (await analytics.top(ctx, "signup", "plan")).rows,
});
```

Run `npx convex dev` once to generate `components.analytics`. After one `signup` with
`plan: "pro"`, `signupsByPlan` returns `[{ value: "pro", count: 1 }]`. The component never
reads auth: the host decides who may call these functions and what `subjectRef` is.

[![npm](https://img.shields.io/npm/v/@vllnt/convex-analytics.svg)](https://www.npmjs.com/package/@vllnt/convex-analytics)
[![CI](https://github.com/vllnt/convex-analytics/actions/workflows/ci.yml/badge.svg)](https://github.com/vllnt/convex-analytics/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/@vllnt/convex-analytics.svg)](LICENSE)

## API

Full reference: [docs/client-sdk.md](docs/client-sdk.md) (main entry, `./convex.config`,
`./test`), [docs/web-preset.md](docs/web-preset.md) (`./web`), [docs/react.md](docs/react.md)
(`./react`), [docs/api-reference.md](docs/api-reference.md) (REST routes).

| Export | Import from | What it does |
| --- | --- | --- |
| [`AnalyticsClient`](docs/client-sdk.md#analyticsclient) | `@vllnt/convex-analytics` | Host client: `new AnalyticsClient<TProps>(components.analytics, config?)` |
| [`track(ctx, name, opts?)`](docs/client-sdk.md#track) | `AnalyticsClient` method, mutation | Store one event and bump its rollups; returns `"tracked"`, `"dropped"` or `"duplicate"` |
| [`metric(ctx, name, opts?)`](docs/client-sdk.md#metric) | `AnalyticsClient` method, query | `{ count, truncated }`: event count, optionally in a `range` and filtered by one dimension value (rollup path reads at most 10,000 rows) |
| [`top(ctx, name, dimension, opts?)`](docs/client-sdk.md#top) | `AnalyticsClient` method, query | `{ rows, truncated }`: values of one dimension ranked by count, from at most 10,000 rollup rows |
| [`timeseries(ctx, name, opts)`](docs/client-sdk.md#timeseries) | `AnalyticsClient` method, query | `{ points, truncated }`: counts per minute, hour or day bucket, from at most 10,000 rollup rows (one per bucket), oldest first |
| [`uniques(ctx, opts)`](docs/client-sdk.md#uniques) | `AnalyticsClient` method, query | Distinct subjects: `{ dau, wau, mau, trend, truncated }`, from at most 10,000 subjects, newest first |
| [`funnel(ctx, steps, opts)`](docs/client-sdk.md#funnel) | `AnalyticsClient` method, query | `{ steps, truncated }`: ordered step conversion per `subjectRef`, at most 10,000 events per step and 30,000 in total |
| [`retention(ctx, opts)`](docs/client-sdk.md#retention) | `AnalyticsClient` method, query | `{ cohorts, truncated }`: cohorts by first-seen bucket, from at most 10,000 subjects |
| [`distribution(ctx, name, measure, opts)`](docs/client-sdk.md#distribution) | `AnalyticsClient` method, query | Histogram of a numeric prop, with `truncated`, from at most 30,000 events |
| [`list(ctx, name, paginationOpts, opts?)`](docs/client-sdk.md#list) | `AnalyticsClient` method, query | One page of raw events, newest first; `numItems` clamped to 1,000 |
| [`session(ctx, sessionRef, opts?)`](docs/client-sdk.md#session) | `AnalyticsClient` method, query | One session (`startTs`, `lastTs`, `endTs?`, `eventCount`, `subjectRef?`) or `null` |
| [`sessions(ctx, paginationOpts, opts?)`](docs/client-sdk.md#sessions) | `AnalyticsClient` method, query | One page of sessions, newest start first, for the scope or one `subjectRef`, in an optional `range`; `numItems` clamped to 1,000 |
| [`configure(ctx, opts?)`](docs/client-sdk.md#configure) | `AnalyticsClient` method, mutation | Store `retentionDays` / `sessionIdleMs` for the crons (its `sampleRate` option is deprecated and ignored) |
| [`AnalyticsConfig`](docs/client-sdk.md#analyticsconfig) | `@vllnt/convex-analytics` (type) | Constructor options |
| [`TrackOpts`](docs/client-sdk.md#trackopts) | `@vllnt/convex-analytics` (type) | Options of `track` |
| [`TrackResult`](docs/client-sdk.md#trackresult) | `@vllnt/convex-analytics` (type) | `"tracked" \| "dropped" \| "duplicate"` |
| [`Scalar`](docs/client-sdk.md#scalar) | `@vllnt/convex-analytics` (type) | `string \| number \| boolean \| null` |
| [`Props`](docs/client-sdk.md#props) | `@vllnt/convex-analytics` (type) | `Record<string, Scalar>` |
| [`Granularity`](docs/client-sdk.md#granularity) | `@vllnt/convex-analytics`, `./react` (type) | `"minute" \| "hour" \| "day"` |
| [`Range`](docs/client-sdk.md#range) | `@vllnt/convex-analytics`, `./react` (type) | `{ from?, to? }` in epoch milliseconds |
| [`Where`](docs/client-sdk.md#where) | `@vllnt/convex-analytics`, `./react` (type) | `{ dim, val }`: one dimension equals one value |
| [`MetricResult`](docs/client-sdk.md#metricresult) | `@vllnt/convex-analytics`, `./react` (type) | `{ count, truncated }` |
| [`TopRow`](docs/client-sdk.md#toprow) | `@vllnt/convex-analytics`, `./react` (type) | `{ value, count }` |
| [`TopResult`](docs/client-sdk.md#topresult) | `@vllnt/convex-analytics`, `./react` (type) | `{ rows, truncated }` |
| [`TimeseriesPoint`](docs/client-sdk.md#timeseriespoint) | `@vllnt/convex-analytics`, `./react` (type) | `{ bucket, count }` |
| [`TimeseriesResult`](docs/client-sdk.md#timeseriesresult) | `@vllnt/convex-analytics`, `./react` (type) | `{ points, truncated }` |
| [`UniquesView`](docs/client-sdk.md#uniquesview) | `@vllnt/convex-analytics`, `./react` (type) | `{ dau, wau, mau, trend, truncated }` |
| [`FunnelStep`](docs/client-sdk.md#funnelstep) | `@vllnt/convex-analytics` (type) | `{ name, count, rate }` |
| [`FunnelResult`](docs/client-sdk.md#funnelresult) | `@vllnt/convex-analytics` (type) | `{ steps, truncated }` |
| [`RetentionCohort`](docs/client-sdk.md#retentioncohort) | `@vllnt/convex-analytics` (type) | `{ cohort, size, retained }` |
| [`RetentionResult`](docs/client-sdk.md#retentionresult) | `@vllnt/convex-analytics` (type) | `{ cohorts, truncated }` |
| [`DistributionBin`](docs/client-sdk.md#distributionbin) | `@vllnt/convex-analytics` (type) | `{ upper, count }` |
| [`DistributionView`](docs/client-sdk.md#distributionview) | `@vllnt/convex-analytics` (type) | `{ bins, overflow, count, sum, truncated }` |
| [`PaginationOpts`](docs/client-sdk.md#paginationopts) | `@vllnt/convex-analytics` (type) | `{ numItems, cursor }` |
| [`EventPage`](docs/client-sdk.md#eventpage) | `@vllnt/convex-analytics` (type) | `{ page, isDone, continueCursor }` |
| [`EventView`](docs/client-sdk.md#eventview) | `@vllnt/convex-analytics` (type) | One raw event returned by `list` |
| [`SessionView`](docs/client-sdk.md#sessionview) | `@vllnt/convex-analytics` (type) | One session returned by `session` and `sessions` |
| [`SessionPage`](docs/client-sdk.md#sessionpage) | `@vllnt/convex-analytics` (type) | `{ page, isDone, continueCursor }` of sessions |
| [`configSet`](docs/client-sdk.md#configset) | `components.analytics.mutations` | Component mutation: store one config value, such as the REST `apiKeys` |
| [`configGet`](docs/client-sdk.md#configget) | `components.analytics.queries` | Component query: read one stored config value, or `null` |
| [`default` (component definition)](docs/client-sdk.md#convexconfig-default-export) | `@vllnt/convex-analytics/convex.config` | Pass to `app.use(...)` |
| [`default` (component definition, `.js` path)](docs/client-sdk.md#convexconfigjs-default-export) | `@vllnt/convex-analytics/convex.config.js` | The same definition under a `.js` specifier |
| [`ComponentApi`](docs/client-sdk.md#componentapi) | `@vllnt/convex-analytics/_generated/component.js` (type) | Type of `components.analytics` |
| [`register`](docs/client-sdk.md#register) | `@vllnt/convex-analytics/test` | Mount the component and its child components in `convex-test` |
| [`default` (test helpers)](docs/client-sdk.md#test-default-export) | `@vllnt/convex-analytics/test` | `{ register, schema, modules }` |
| [`webDimensions`](docs/web-preset.md#webdimensions) | `@vllnt/convex-analytics/web` | The nine web prop keys to pass as `dimensions` |
| [`WebDimension`](docs/web-preset.md#webdimension) | `@vllnt/convex-analytics/web` (type) | One key of `webDimensions` |
| [`parseUserAgent`](docs/web-preset.md#parseuseragent) | `@vllnt/convex-analytics/web` | `User-Agent` to `{ device, browser, os }` |
| [`UserAgentInfo`](docs/web-preset.md#useragentinfo) | `@vllnt/convex-analytics/web` (type) | Result of `parseUserAgent` |
| [`geoFromHeaders`](docs/web-preset.md#geofromheaders) | `@vllnt/convex-analytics/web` | Cloudflare / Vercel headers to `{ country, region?, city? }` |
| [`GeoInfo`](docs/web-preset.md#geoinfo) | `@vllnt/convex-analytics/web` (type) | Result of `geoFromHeaders` |
| [`trackPageview`](docs/web-preset.md#trackpageview) | `@vllnt/convex-analytics/web` | Build web props and `track` a `"page_view"` event |
| [`TrackPageviewOpts`](docs/web-preset.md#trackpageviewopts) | `@vllnt/convex-analytics/web` (type) | Options of `trackPageview` |
| [`Utm`](docs/web-preset.md#utm) | `@vllnt/convex-analytics/web` (type) | `{ source?, medium?, campaign? }` |
| [`useMetric`](docs/react.md#usemetric) | `@vllnt/convex-analytics/react` | Reactive `metric` (`{ count, truncated }`) through a host query |
| [`useTop`](docs/react.md#usetop) | `@vllnt/convex-analytics/react` | Reactive `top` (`{ rows, truncated }`) through a host query |
| [`useTimeseries`](docs/react.md#usetimeseries) | `@vllnt/convex-analytics/react` | Reactive `timeseries` through a host query |
| [`useUniques`](docs/react.md#useuniques) | `@vllnt/convex-analytics/react` | Reactive `uniques` through a host query |
| [`MetricArgs`](docs/react.md#metricargs) | `@vllnt/convex-analytics/react` (type) | Expected args of the host `metric` query |
| [`TopArgs`](docs/react.md#topargs) | `@vllnt/convex-analytics/react` (type) | Expected args of the host `top` query |
| [`TimeseriesArgs`](docs/react.md#timeseriesargs) | `@vllnt/convex-analytics/react` (type) | Expected args of the host `timeseries` query |
| [`UniquesArgs`](docs/react.md#uniquesargs) | `@vllnt/convex-analytics/react` (type) | Expected args of the host `uniques` query |

## Common tasks

Count one dimension value in a date range, as a total and per day:

```ts
// convex/reports.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { query } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics, { dimensions: ["plan"] });

export const proSignups = query({
  args: { from: v.number(), to: v.number() },
  returns: v.object({
    total: v.number(),
    daily: v.array(v.object({ bucket: v.number(), count: v.number() })),
  }),
  handler: async (ctx, { from, to }) => {
    const range = { from, to };
    const where = { dim: "plan", val: "pro" };
    const { count: total } = await analytics.metric(ctx, "signup", { range, where });
    const { points: daily } = await analytics.timeseries(ctx, "signup", { granularity: "day", range, where });
    return { total, daily };
  },
});
```

Count an outcome once, even when the mutation is retried, with your own `dedupeKey`:

```ts
// convex/games.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { mutation } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics, { dimensions: ["puzzleId"] });

export const solved = mutation({
  args: { userId: v.string(), puzzleId: v.string(), seconds: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, puzzleId, seconds }) => {
    const result = await analytics.track(ctx, "solved", {
      subjectRef: userId,
      props: { puzzleId, seconds },
      dedupeKey: `${puzzleId}:${userId}`,
    });
    return result === "tracked";
  },
});
```

Show a user's recent sessions, newest first, a page at a time:

```ts
// convex/sessions.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { query } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics);

export const recentSessions = query({
  args: { userId: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    sessions: v.array(v.object({ sessionRef: v.string(), startTs: v.number(), eventCount: v.number() })),
    next: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { userId, cursor }) => {
    const page = await analytics.sessions(ctx, { numItems: 20, cursor }, { subjectRef: userId });
    return {
      sessions: page.page.map(({ sessionRef, startTs, eventCount }) => ({ sessionRef, startTs, eventCount })),
      next: page.isDone ? null : page.continueCursor,
    };
  },
});
```

Compare platforms (web against mobile): add a `platform` prop to `dimensions` and read
`top(ctx, name, "platform")` or a `where: { dim: "platform", val: "ios" }` filter, or give each
platform its own `scope` ([multi-product](docs/multi-product.md)).

Funnel, retention and a histogram of a numeric prop:

```ts
// convex/insights.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { query } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics);

export const insights = query({
  args: { from: v.number(), to: v.number() },
  returns: v.object({ checkoutRate: v.number(), cohorts: v.number(), underOneMinute: v.number() }),
  handler: async (ctx, { from, to }) => {
    const range = { from, to };
    const { steps } = await analytics.funnel(ctx, ["view", "add_to_cart", "checkout"], { range });
    const { cohorts } = await analytics.retention(ctx, { cohortRange: range, periods: 7 });
    const times = await analytics.distribution(ctx, "solved", "seconds", {
      buckets: [60, 300, 900],
      range,
    });
    return {
      checkoutRate: steps.at(-1)?.rate ?? 0,
      cohorts: cohorts.length,
      underOneMinute: times.bins[0]?.count ?? 0,
    };
  },
});
```

Read aggregates reactively in React: re-export a host query, then pass it to a hook:

```ts
// convex/dashboard.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { query } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics);

export const metric = query({
  args: { name: v.string() },
  returns: v.object({ count: v.number(), truncated: v.boolean() }),
  handler: async (ctx, { name }) => await analytics.metric(ctx, name),
});
```

```tsx
// src/SignupCount.tsx
import { useMetric } from "@vllnt/convex-analytics/react";

import { api } from "../convex/_generated/api";

export function SignupCount() {
  const metric = useMetric(api.dashboard.metric, { name: "signup" });
  return <p>{metric === undefined ? "Loading" : `${String(metric.count)} signups`}</p>;
}
```

Track page views from an HTTP action with the web preset:

```ts
// convex/http.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { trackPageview, webDimensions } from "@vllnt/convex-analytics/web";
import { httpRouter } from "convex/server";

import { components } from "./_generated/api";
import { httpAction } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics, { dimensions: [...webDimensions] });

const http = httpRouter();
http.route({
  path: "/pageview",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const body = (await request.json()) as { path: string; referrer?: string };
    await trackPageview(analytics, ctx, {
      path: body.path,
      referrer: body.referrer,
      ua: request.headers.get("user-agent") ?? undefined,
      headers: request.headers,
    });
    return new Response(null, { status: 204 });
  }),
});
export default http;
```

Set raw-event retention and the session idle timeout for the crons (run once, for example
with `npx convex run setup:configureAnalytics`):

```ts
// convex/setup.ts
import { AnalyticsClient } from "@vllnt/convex-analytics";
import { v } from "convex/values";

import { components } from "./_generated/api";
import { internalMutation } from "./_generated/server";

const analytics = new AnalyticsClient(components.analytics, {
  retentionDays: 30,
  sessionIdleMs: 15 * 60 * 1000,
});

export const configureAnalytics = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await analytics.configure(ctx);
    return null;
  },
});

export const setApiKey = internalMutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, { key }) => {
    await ctx.runMutation(components.analytics.mutations.configSet, {
      scope: "default",
      key: "apiKeys",
      value: JSON.stringify([key]),
    });
    return null;
  },
});
```

Expose the REST routes: mount with an `httpPrefix`, store a key with `setApiKey` above, then
call a route with that key ([REST API](docs/api-reference.md)):

```ts
// convex/convex.config.ts
import analytics from "@vllnt/convex-analytics/convex.config";
import { defineApp } from "convex/server";

const app = defineApp();
app.use(analytics, { httpPrefix: "/analytics" });
export default app;
```

```bash
curl -H "x-api-key: $ANALYTICS_API_KEY" \
  "https://<deployment>.convex.site/analytics/metric?name=signup"
```

Re-derive rollups after changing `dimensions` (`backfill` is internal to the component, so
run it from the CLI; it handles one event name per call).

> [!WARNING]
> `backfill` deletes every rollup row of that `(scope, name)` and rebuilds them only from raw
> events still retained, so buckets older than `retentionDays` drop to 0. Run it only when the
> retained raw events cover every bucket you still need.

```bash
npx convex run --component analytics internal_mutations:backfill \
  '{"scope":"default","name":"signup","dimensions":["plan"],"granularities":["day"]}'
```

## Errors and fixes

Input errors are a `ConvexError` whose `data` is `{ code, message }`; REST routes return
them as `400 { "error", "code" }`. Branch on `data.code`.

| Error | Cause | Fix |
| --- | --- | --- |
| `EMPTY_STRING` | `scope`, `name`, `subjectRef`, `sessionRef` (also in `session` / `sessions`), `dedupeKey`, a `dimensions` entry, a `configSet` `key`, or a read's `dimension`, `where.dim`, `funnel` step or `distribution` `measure` is `""` (writes, reads and `backfill`) | Omit the optional field instead of passing `""`; pass a non-empty value otherwise |
| `STRING_TOO_LONG` | A write (`track`, `POST /track`, `configSet`, `configure`) got a `scope`, `name`, `subjectRef`, `sessionRef`, `dedupeKey`, `dimensions` entry or config `key` over 512 characters (Unicode code points) | Shorten or hash the value |
| `INVALID_TIMESTAMP` | `ts`, `range.from` or `range.to` is `NaN` or infinite (REST: a blank or non-numeric `from` / `to`) | Pass epoch milliseconds as finite numbers |
| `INVALID_SAMPLE_RATE` | `sampleRate` is not a number from 0 to 1 | Use a value in `[0, 1]` |
| `INVALID_PROP_KEY` | A `props` key is not printable ASCII, is over 1024 characters, or starts with `$` (checked by `POST /track`; Convex rejects such keys first on function calls) | Rename the key |
| `INVALID_PROP_VALUE` | A `props` value is `NaN`, infinite, an object or an array | Send flat scalar values only |
| `INVALID_COUNT` | `limit`, `periods` or `numItems` is not a positive integer | Pass an integer of 1 or more |
| `INVALID_CURSOR` | A `list` or `sessions` cursor is `""`, blank, or not in the form that call returns | Pass `null` or the previous `continueCursor` |
| `INVALID_BUCKETS` | A `distribution` bucket bound is `NaN` or infinite | Pass finite numbers |
| `INVALID_CONFIG` | `retentionDays` or `sessionIdleMs` passed to `configure` or `configSet` is not a positive finite number, or a `configSet` `sampleRate` is not a number from 0 to 1 | Pass a number above 0 (`sampleRate`: from 0 to 1) |
| `Funnel requires at least 2 steps` | `funnel` got fewer than 2 steps (a plain `Error`, not a `ConvexError`) | Pass 2 or more event names |
| `backfill requires at most 30000 retained events; existing rollups were preserved` | `backfill` found more than 30,000 raw events for the name (plain `Error`) | Wait for `prune` to remove old events or lower `retentionDays`, then retry |
| `backfill would read or write too many rollup rows for one mutation; existing rollups were preserved` | The existing rollup rows to delete plus the new rows to write pass 15,000, or the events plus existing rows pass 30,000 reads (plain `Error`) | Backfill fewer `granularities` or `dimensions`, or wait for `prune` to remove old events, then retry |
| Convex argument validation error | An argument does not match the function validator, for example a nested `props` value or an unknown granularity | Match the types in [docs/client-sdk.md](docs/client-sdk.md) |
| 401 `Missing x-api-key header` | REST request without `x-api-key` | Send the header |
| 401 `API keys not configured` | No `apiKeys` config row for the request's `scope`, or the stored value is `""` | Store keys with `configSet` for that scope |
| 401 `Invalid API key` | The key is not in the scope's `apiKeys` list | Send a stored key or add it |
| 500 `API keys misconfigured` | The stored `apiKeys` value is not a JSON array of strings | Store `JSON.stringify(["key"])` |
| 500 without an `error` or `code` from this package | `POST /track` lost a burst of parallel writes after Convex's optimistic concurrency retries ran out (or another unhandled failure, such as a Convex argument-validator error); the event is not stored | Retry a conflict; it is safe to retry. Fix the input for a validator error |
| 400 `Invalid JSON body` | `POST /track` body is not JSON | Send a JSON body |
| 400 `Body must be a JSON object` | `POST /track` body is an array, `null` or a scalar | Send a JSON object |
| 400 `name is required` | `POST /track` without a non-empty string `name` | Add `name` |
| 400 `dimensions (string[]) is required` | `POST /track` without a `dimensions` string array | Add `"dimensions": []` or your keys |
| 400 `props must be a flat object of scalar values` | `POST /track` `props` is not an object | Send an object of scalars |
| 400 `granularities must be an array of minute, hour, or day` | `POST /track` `granularities` has another value | Use `minute`, `hour` or `day` |
| 400 `name parameter required` | `GET /metric` or `/top` or `/timeseries` without `name` | Add `?name=` |
| 400 `dimension parameter required` | `GET /top` without `dimension` | Add `&dimension=` |
| 400 `granularity must be minute, hour, or day` | `GET /timeseries` or `/uniques` with another `granularity` | Use `minute`, `hour` or `day` |

## Limits and gotchas

- It serves the in-app counts your Convex functions read; it complements a data warehouse and
  does not replace one. Questions on props not listed in `dimensions` (unless you `backfill`
  while the raw events are retained), or on raw events older than `retentionDays`, need an
  export of the raw events (for example by paging `list`) to your own store.
- Write throughput per `(scope, name)` is limited by the shared rows every `track` of that name
  updates: its rollup rows and its lifetime counter, and, for calls that share one `sessionRef` or
  `subjectRef`, that session's rate-limit bucket and its session or subject row. Under a burst of
  parallel calls, some fail with an optimistic
  concurrency error (`POST /track`: a 500) and the event is not stored: retry failed calls or
  queue ingest.
- Writes accept at most 512 characters (Unicode code points) in `scope`, `name`, `subjectRef`,
  `sessionRef`, `dedupeKey`, each `dimensions` entry and a config `key` (`track`, `POST /track`,
  `configSet`, `configure`); longer values throw `STRING_TOO_LONG`. Reads and `backfill` accept
  longer values, so rows stored earlier with them stay readable, but `track`, `configSet` and
  `configure` for those values now throw. On `POST /track` a `scope` that long usually gets
  `401 API keys not configured` first, because `configSet` refuses its `apiKeys` row (a row
  stored before 0.2.0 passes the key check, and then `400` follows).
- `track` returns `"dropped"` (no error) when sampled out, or when a `sessionRef` exceeds its
  rate limit: a token bucket per `(scope, sessionRef)` refilling 100 events per minute with
  capacity 10. The limit is fixed. Events without `sessionRef` skip the limiter.
- Only keys listed in `dimensions` are rolled up; other props are stored on the raw event but
  cannot be read with `metric` / `top` / `timeseries`. Changing `dimensions` does not rewrite
  past rollups: run `backfill`, which can only use raw events not yet pruned. Raw events (for
  `funnel`, `distribution`, `list`, `backfill`) are kept only for `retentionDays`. Rollups are
  kept forever unless you run `backfill`: it deletes every rollup row of that name and rebuilds
  them only from raw events still retained, so buckets older than `retentionDays` drop to 0.
- Rollup values are strings: `true`, `1` and `null` become `"true"`, `"1"` and `"null"`, so
  `top` returns strings and `where: { dim, val: 1 }` also matches the string `"1"`.
- `top`, and `metric` with a `range` or `where`, read only `day` rollups: if `granularities`
  leaves out `"day"` they return no rows and a count of 0. `timeseries` at a granularity you do
  not write returns no points. An empty `granularities` array means `["day"]`.
- `timeseries` returns only buckets that have events; it does not fill gaps with zeros.
- `metric` without `range` and `where` reads a lifetime counter (16 shards) that `prune` and
  `backfill` never change.
- Capped reads tell you when they were cut short: `metric`, `top`, `timeseries`, `uniques`,
  `funnel`, `retention` and `distribution` return `truncated: boolean`, which is `true` only
  when more rows matched than the cap (reaching the cap exactly is not flagged). The result then
  covers the oldest rows read; narrow the range. `top` without a range is an exception: it reads
  by value, so a cut keeps the values that sort first and may undercount the last one; pass a
  range. `uniques` is the other: it reads newest first (see below). REST `GET /metric`,
  `GET /top`, `GET /timeseries` and `GET /uniques` return the same flag.
- `metric` (except the lifetime counter), `top` and `timeseries` read at most 10,000 rollup
  rows, oldest bucket first (`top` without a range: in value order). `metric` with a `range` or
  `where`, and `timeseries`, read one row per bucket of that series, so a cut `timeseries`
  returns complete points for the oldest 10,000 buckets and leaves out the newer ones.
  `top` without range bounds reads only that dimension's rows (one per value per day); with a
  `from` or `to` it reads every dimension's rows of the buckets in range.
- `top`: `limit` defaults to 20 and is capped at 100.
- `funnel` reads at most 10,000 events per step and 30,000 events in total, oldest first, and
  skips events without `subjectRef`. Each distinct step name is read once and gets an equal share
  of the total (a 4-step funnel reads at most 7,499 events per step). A repeated step name needs
  a later event each time. Default range: the 30 days before `range.to` (or now).
- `retention` reads at most 10,000 subjects and caps `periods` at 30. A subject counts only in
  the period of its last event, not in every period it returned.
- `uniques` counts each subject once, at its last event, among subjects last seen inside
  `range`: `wau` / `mau` are those last seen within 7 / 30 days before `range.to`, so a `range`
  shorter than 30 days caps `mau` at the subjects in that range. `dau` is the rounded mean of the
  `trend`, which has one entry per `granularity` bucket that has a subject (empty buckets are left
  out of both; per hour with `"hour"`), and a subject seen again after
  `range.to` is not counted. Default range: the 30 days before `range.to`.
- `uniques` reads at most 10,000 subjects, newest last-seen first, so `wau` and `mau` (windows
  that end at `range.to`) stay exact as long as the cut falls before them. Each subject row is
  one distinct subject, so a cut never double-counts. With `truncated: true`, `wau`, `mau` and
  every `trend` entry are lower bounds: `trend` buckets older than the oldest subject read are
  missing, that oldest bucket may be partial, and `dau` averages only the buckets returned, so
  it can be higher or lower than the full value. Narrow the range for exact numbers.
- `distribution` reads at most 30,000 events, oldest first, then applies `where`; non-numeric
  measure values are ignored. Default `range.from` is 0.
- `list` clamps `numItems` to 1,000: a larger value returns a 1,000-event page without an
  error, and `continueCursor` continues from there. `sessions` clamps the same way.
- `session` / `sessions` read the session rows `track` writes for events with a `sessionRef`.
  `startTs` is the `ts` of the session's first tracked event (a later event with an older `ts`
  does not move it), `subjectRef` is the latest one tracked with the session, and `endTs` is set
  only after the close-sessions cron closed it (absent while open). `sessions` filters by
  `startTs` within an inclusive `range`. `prune` deletes closed sessions older than
  `retentionDays`, so they then read as `null` or are left out.
- `retentionDays` (default 90) and `sessionIdleMs` (default 30 minutes) take effect only after
  `configure`; until then the crons use the defaults. `configure`'s `sampleRate` option is
  deprecated: stored but ignored (`track` uses the client's `sampleRate`); it will be removed
  or applied in a future major. `configSet` accepts only values
  `configure` accepts for these three keys, and the crons ignore a stored value that is not a
  positive finite number.
- `dedupeKey` matches only retained raw events: after `prune` deletes the first event, the same
  key tracks again.
- `prune` (cron `analytics:prune-events`) runs every 24 hours and `closeSessions` (cron
  `analytics:close-sessions`) every 30 minutes; each deletes or closes at
  most 500 rows per run and reschedules itself, and they page through scopes 100 at a time.
  `prune` also deletes closed sessions whose last event is older than `retentionDays`, so a
  `sessionRef` seen again after that starts a new session with `seq` 0.
- `backfill` reads at most 30,001 events and throws if there are more than 30,000. It also
  throws, before changing anything, when the old rollup rows it deletes plus the new rows it
  writes pass 15,000, or the events plus the old rows pass 30,000 reads, so it stays inside
  Convex's per-mutation limits.
- The `metric`, `top`, `timeseries`, `uniques`, `funnel`, `retention`, `distribution` and
  `backfill` caps are upper bounds: Convex's own per-function limits on documents read and execution time can end the call
  earlier (the document caps stay under Convex's 32,000-document read limit, but large `props`
  can still pass its 16 MiB read limit), so narrow the range (or, for `backfill`, the retained
  events) when a call fails.
- `minute`, `hour` and `day` buckets, and range bounds rounded to them, use UTC epoch
  boundaries (a `day` bucket starts at 00:00 UTC). A host in another time zone that wants its
  own local days must pass UTC-aligned ranges and shift results itself.
- REST routes exist only when the component is mounted with `httpPrefix` (it must start with
  `/`). `GET /metric` ignores `dim` without `val` (and the reverse). `POST /track` ignores a
  `ts`, `subjectRef`, `sessionRef`, `dedupeKey` or `sampleRate` of the wrong type instead of
  rejecting it.
- REST `scope`: a value that is not a string, or is `""`, silently becomes `"default"`, so the
  request is checked against and writes to the `"default"` scope.
- `POST /track` rejects invalid JSON and a non-object body with 400 before it checks the API
  key; the other body checks run after the key check.
- Peer warnings: `@convex-dev/rate-limiter` 0.4.3 depends on `@convex-dev/batch-worker` 0.3.5,
  which accepts `convex-helpers@^0.1.127`. Every `convex-helpers` version in that range asks
  for `convex` 1.46 or later (0.1.127 and 0.1.136 ask for `^1.46.0`, 0.1.137 for `^1.49.0`),
  so `convex` 1.45 warns although this package's peer is `^1.45.0`.
- Importing `@vllnt/convex-analytics/convex.config` in plain Node fails with
  `ERR_MODULE_NOT_FOUND` inside `@convex-dev/batch-worker` (a child of
  `@convex-dev/rate-limiter`); the Convex CLI bundler loads it fine.
- `@vllnt/convex-analytics/test` is TypeScript source that calls `import.meta.glob`: run it
  under Vitest (or Vite) with `convex-test`.

## Compatibility

- `convex`: peer `^1.45.0`, required. `convex` 1.45.0 itself requires Node 20 or later.
- `react`: peer `>=18.0.0`, optional; only `@vllnt/convex-analytics/react` imports React.
- Node: `engines` is `>=20`, because `convex` 1.45.0 (the lowest supported peer) requires it.
- ESM only; there is no CommonJS build.
- The component's functions run in Convex's default runtime. `./web` helpers are plain
  host-side functions with no dependencies. `./react` hooks need a `ConvexProvider`.
- CI type-checks the README and docs examples against `convex` 1.45.0.

## Testing

Run the repository's tests:

```bash
pnpm test
```

Test host code that uses the component with `convex-test` under Vitest:

```ts
// convex/analytics.test.ts
import analyticsTest from "@vllnt/convex-analytics/test";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

test("signups are counted by plan", async () => {
  const t = convexTest(schema, modules);
  analyticsTest.register(t);
  await t.mutation(api.analytics.signup, { userId: "u1", plan: "pro" });
  expect(await t.query(api.analytics.signupsByPlan, {})).toEqual([{ value: "pro", count: 1 }]);
});
```

`register(t, name?)` registers the component under `name` (default `"analytics"`) and its
child components under `<name>/shardedCounter` and `<name>/rateLimiter`.

## Security

- The component reads no auth. The host gates every call and passes opaque `subjectRef` /
  `sessionRef` strings in.
- Component tables are sandboxed: the host reaches them only through the exported functions.
- REST routes require an `x-api-key` header, compared against the scope's `apiKeys` config
  with a loop that does not stop at the first differing character (it returns early only when
  the lengths differ). Store keys from a trusted internal mutation; never ship them to a browser.
- Invalid input is rejected with a typed `ConvexError` (see [Errors and fixes](#errors-and-fixes)).
- The component never logs event data. Props and refs are stored as given, so keep personal
  data out of them; the web preset stores `path`, `referrer` and geo headers as received.

See [docs/architecture.md](docs/architecture.md) and [SECURITY.md](https://github.com/vllnt/convex-analytics/blob/main/SECURITY.md).

## Related packages

No public @vllnt package depends on, is tested with, or has an example using this package today.

## Contributing

See [CONTRIBUTING.md](https://github.com/vllnt/convex-analytics/blob/main/CONTRIBUTING.md).

## Links

- Docs and changelog: [oss.vllnt.com/packages/convex-analytics](https://oss.vllnt.com/packages/convex-analytics) · [release feed](https://oss.vllnt.com/packages/convex-analytics/rss.xml)
- All @vllnt packages: [oss.vllnt.com](https://oss.vllnt.com) · [search packages and docs on index.vllnt.com](https://index.vllnt.com)
- Source and issues: [GitHub](https://github.com/vllnt/convex-analytics) · [issues](https://github.com/vllnt/convex-analytics/issues) · [npm](https://www.npmjs.com/package/@vllnt/convex-analytics)
- Questions and updates: [Discord](https://bntvllnt.com/discord) · [X @bntvllnt](https://x.com/bntvllnt)
- Company and author: [vllnt.com](https://vllnt.com) · [bntvllnt.com](https://bntvllnt.com) · [GitHub @bntvllnt](https://github.com/bntvllnt) · [LinkedIn](https://linkedin.com/in/bntvllnt)
- Sponsor: [GitHub Sponsors](https://github.com/sponsors/bntvllnt)

## License

MIT. See [LICENSE](LICENSE).

---

Part of [vllnt open source](https://oss.vllnt.com) · [Package page](https://oss.vllnt.com/packages/convex-analytics) · [vllnt.com](https://vllnt.com) · Built by [bntvllnt](https://bntvllnt.com)
