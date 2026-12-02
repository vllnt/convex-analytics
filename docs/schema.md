# Database Schema

Six sandboxed tables. Generic and domain-neutral — zero hardcoded web fields, zero
`v.any()`. Schema source of truth: `src/component/schema.ts` in the package
(`packages/convex-analytics/src/component/schema.ts` in the repository).

## events

Raw event log. One row per tracked event. TTL-pruned past `retentionDays`. Rollups are kept
forever unless you run `backfill`: it deletes every rollup row of that name and rebuilds them
only from raw events still retained, so buckets older than `retentionDays` drop to 0.

| Field        | Type                   | Description                                                      |
| ------------ | ---------------------- | ---------------------------------------------------------------- |
| `scope`      | string                 | Multi-tenant partition. Default `"default"`.                     |
| `name`       | string                 | Free-string event name (e.g. `"signup"`, `"page_view"`).         |
| `subjectRef` | string?                | Opaque subject identifier (user id, device id, …).               |
| `sessionRef` | string?                | Opaque session identifier.                                       |
| `props`      | record<string, scalar> | Flat host props. Scalar = string \| number \| boolean \| null.   |
| `ts`         | number                 | Event time (epoch ms).                                           |
| `seq`        | number                 | Sequence within the session (derived from `session.eventCount`). |
| `dedupeKey`  | string?                | Optional idempotency key.                                        |

**Indexes:**

| Index                 | Fields                  | Purpose                                  |
| --------------------- | ----------------------- | ---------------------------------------- |
| `by_scope_name_ts`    | [scope, name, ts]       | funnel, distribution, list, backfill.    |
| `by_scope_ts`         | [scope, ts]             | Retention prune.                         |
| `by_dedupe`           | [scope, dedupeKey]      | Dedupe lookup at ingest.                 |

## rollups

Pre-aggregated counts, incremented on write. One row per
`(scope, name, granularity, bucket, dim, val)`. The row with `dim = ""` and `val = ""` is
the **total** for that bucket; one row per host-declared dimension value present in `props`.

| Field         | Type                        | Description                                        |
| ------------- | --------------------------- | -------------------------------------------------- |
| `scope`       | string                      | Partition.                                         |
| `name`        | string                      | Event name.                                        |
| `granularity` | "minute" \| "hour" \| "day" | Bucket size.                                       |
| `bucket`      | number                      | Bucket start (epoch ms, truncated to granularity). |
| `dim`         | string                      | Dimension key (`""` = total).                      |
| `val`         | string                      | Dimension value (`""` = total).                    |
| `count`       | number                      | Events in this bucket/dimension.                   |

**Indexes:**

| Index                           | Fields                                       | Purpose                                           |
| ------------------------------- | -------------------------------------------- | ------------------------------------------------- |
| `by_scope_name_gran_bucket_dim` | [scope, name, granularity, bucket, dim, val] | top reads, on-write upsert.                       |
| `by_scope_name_gran_dim_val_bucket` | [scope, name, granularity, dim, val, bucket] | metric / timeseries reads of one series, backfill. |

## subjects

Per-subject lifecycle, for uniques and retention. Upserted on every event that carries a
`subjectRef`.

| Field        | Type   | Description                    |
| ------------ | ------ | ------------------------------ |
| `scope`      | string | Partition.                     |
| `subjectRef` | string | Opaque subject identifier.     |
| `firstSeen`  | number | Earliest event ts.             |
| `lastSeen`   | number | Latest event ts.               |
| `eventCount` | number | Total events for this subject. |

**Indexes:**

| Index                | Fields              | Purpose                                           |
| -------------------- | ------------------- | ------------------------------------------------- |
| `by_scope_subject`   | [scope, subjectRef] | Direct lookup / upsert.                           |
| `by_scope_firstSeen` | [scope, firstSeen]  | Cohort (retention) scans.                         |
| `by_scope_lastSeen`  | [scope, lastSeen]   | Uniques: loads only subjects active in the range. |

## sessions

Optional generic session aggregates. Created when an event carries a `sessionRef`; closed
by the `closeSessions` function (cron `analytics:close-sessions`) after `sessionIdleMs`, and
deleted by `prune` (cron `analytics:prune-events`) once its last event is older than
`retentionDays`. Read with `session` (one by `sessionRef`) and `sessions` (pages by start time,
optionally for one subject).

| Field        | Type    | Description                               |
| ------------ | ------- | ----------------------------------------- |
| `scope`      | string  | Partition.                                |
| `sessionRef` | string  | Opaque session identifier.                |
| `subjectRef` | string? | Subject the session belongs to, if known. |
| `startTs`    | number  | First event ts.                           |
| `endTs`      | number? | Set when the session is closed by cron.   |
| `lastTs`     | number  | Latest event ts.                          |
| `eventCount` | number  | Events in the session.                    |

**Indexes:**

| Index              | Fields              | Purpose                                    |
| ------------------ | ------------------- | ------------------------------------------ |
| `by_scope_session` | [scope, sessionRef] | Direct lookup / upsert.                    |
| `by_scope_endTs_lastTs` | [scope, endTs, lastTs] | Idle open-session scan for close-sessions cron; stale closed-session scan for prune. |
| `by_scope_startTs` | [scope, startTs] | `sessions` pages for a scope, newest start first. |
| `by_scope_subject_startTs` | [scope, subjectRef, startTs] | `sessions` pages for one subject, newest start first. |

## scopes

Registry of every scope the component has seen. Written the first time a scope is seen by
`track`, `configSet` or `configure`; the `prune` and `closeSessions` functions (crons
`analytics:prune-events` and `analytics:close-sessions`) page through it to
visit each scope.

| Field   | Type   | Description |
| ------- | ------ | ----------- |
| `scope` | string | Partition.  |

**Indexes:**

| Index      | Fields  | Purpose                         |
| ---------- | ------- | ------------------------------- |
| `by_scope` | [scope] | Existence check; cron paging.   |

## config

Config keyed by `(scope, key)`; values are strings. `client.configure(ctx, { ... })` writes
`retentionDays`, `sessionIdleMs` (read by the crons) and `sampleRate` (deprecated: stored but ignored). The
component mutation `configSet` writes any key, including the REST `apiKeys` array (JSON string).

| Field   | Type   | Description                                                             |
| ------- | ------ | ----------------------------------------------------------------------- |
| `scope` | string | Partition.                                                              |
| `key`   | string | Config key (`retentionDays`, `sampleRate`, `sessionIdleMs`, `apiKeys`). |
| `value` | string | String-encoded value.                                                   |

**Indexes:**

| Index          | Fields       | Purpose               |
| -------------- | ------------ | --------------------- |
| `by_scope_key` | [scope, key] | Direct config lookup. |

## Child components

| Component      | Package                       | Role                                     |
| -------------- | ----------------------------- | ---------------------------------------- |
| shardedCounter | `@convex-dev/sharded-counter` | O(1) total per `(scope, name)` (16 shards). |
| rateLimiter    | `@convex-dev/rate-limiter`    | Token bucket per `(scope, sessionRef)` at ingest. |
