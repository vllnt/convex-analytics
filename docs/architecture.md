# Architecture

## Write path — rollup-on-write

`track` aggregates as the event lands (no rollup lag). Unfiltered lifetime metrics read a
fixed-shard counter; ranged/filtered metrics, top values, and time series scan matching rollup
rows. They avoid raw-event scans but are not generally O(1).

Every `track` of one `(scope, name)` updates the same total rollup row for each bucket and the
same lifetime counter, and calls that share one `sessionRef` or `subjectRef` update that
session's rate-limit bucket and its session or subject row, so write throughput per
`(scope, name)` is limited by these shared rows. Under a burst of
parallel calls, some fail with an optimistic concurrency error and the event is not stored (REST:
`POST /track` returns `500`): retry failed calls or queue ingest.

```text
track(ctx, name, opts)
  |
  +- 1. Rate limit (when sessionRef set: token bucket per (scope, sessionRef)) -> "dropped" if over
  |
  +- 2. Sampling (when sampleRate < 1) -> "dropped" for the sampled-out fraction
  |
  +- 3. Dedupe (when dedupeKey set + already exists in scope) -> "duplicate"
  |
  +- 4. Register the scope in `scopes` (first event only), insert raw event
  |     (seq derived from session.eventCount)
  |
  +- 5. Upsert session (when sessionRef set)
  |
  +- 6. Upsert subject (when subjectRef set: firstSeen/lastSeen/eventCount)
  |
  +- 7. Rollup-on-write: for each distinct granularity bucket, increment the total row
  |     and one row per distinct host-declared dimension present in props
  |
  +- 8. Sharded counter increment (keyed by (scope, name))
  |
  +- return "tracked"
```

Reads come straight from the pre-aggregated `rollups` table (or the sharded counter for an
unbounded total) — `metric`, `top`, and `timeseries` never scan raw events. `funnel`,
`distribution`, and `list` read the `events` table; `retention` and `uniques` read `subjects`;
`session` and `sessions` read the `sessions` table that `track` upserts.

Bounded reads: `metric` (rollup path), `top` and `timeseries` read at most 10,000 rollup rows,
`uniques` at most 10,000 subjects (newest last-seen first, so `wau` / `mau` stay exact longest),
`funnel` at most 10,000 events per step and 30,000 in total, `retention` at most 10,000
subjects, and `distribution` at most 30,000 events. Each reads one row past its cap, so it returns
`truncated: true` only when more rows exist. A cut `timeseries` keeps complete points for its
oldest buckets; a cut `uniques` gives lower bounds for `wau`, `mau` and `trend`, and its `dau`
averages only the buckets read. `list` and `sessions` clamp `numItems` to 1,000, and
`session` reads one row by `sessionRef`. The
lifetime counter path of `metric` reads a fixed number of shards and is never cut short.

## Child components

| Component      | Package                       | Role                                               |
| -------------- | ----------------------------- | -------------------------------------------------- |
| shardedCounter | `@convex-dev/sharded-counter` | O(1) total per `(scope, name)` (16 shards).        |
| rateLimiter    | `@convex-dev/rate-limiter`    | Token bucket per `(scope, sessionRef)` (100/min, burst 10). |

Both are mounted in `src/component/convex.config.ts` with `component.use(...)`.

## Crons

Both run inside the component, are idempotent, and visit every scope in the `scopes` table.

The dashboard lists them by cron name; each calls an internal mutation in
`internal_mutations.ts`.

| Cron name                  | Function        | Schedule | What it does                                                                       |
| -------------------------- | --------------- | -------- | ---------------------------------------------------------------------------------- |
| `analytics:prune-events`   | `prune`         | 24 hours | Deletes raw events older than `retentionDays` per scope, and closed sessions whose last event is older; it never touches rollups. |
| `analytics:close-sessions` | `closeSessions` | 30 min   | Sets `endTs` (to the last event time) on sessions idle past `sessionIdleMs`.       |

Each run handles at most 500 rows per scope and schedules itself again when it hit that cap; scopes
are visited 100 at a time. `retentionDays` and `sessionIdleMs` come from the `config` table
(written by `configure`), else 90 days and 30 minutes; a stored value that is not a positive
finite number is ignored and the default is used.

`backfill` is a non-cron internal mutation that deletes and re-derives a `(scope, name)`'s
rollups from the retained raw events, for example after changing dimensions. Rollups are kept
forever unless you run `backfill`: it deletes every rollup row of that name and rebuilds them only
from raw events still retained, so buckets older than `retentionDays` drop to 0. It is not part
of the host-facing API; run it with
`npx convex run --component analytics internal_mutations:backfill '{...}'`. It throws when more
than 30,000 raw events exist for the name, or when the old rollup rows it deletes plus the
new rows it writes pass 15,000 (or the events plus old rows pass 30,000 reads). It does not change the lifetime counter.

## Isolation

Tables are sandboxed: the host reaches them only through the exported functions. The
component never reads host or sibling tables. Host data enters only as opaque strings
(`subjectRef`, `sessionRef`) or host-typed scalar `props` — never `v.any()`.
