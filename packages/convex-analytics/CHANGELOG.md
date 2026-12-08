# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Internal: code meets @vllnt/eslint-config 2.4.0 and @vllnt/typescript with no loosening; no API change.

## [0.3.0] - 2026-12-02

### Added

- `session(ctx, sessionRef, { scope? })` and `sessions(ctx, paginationOpts, { subjectRef?, range?, scope? })` read the session rows `track` already writes for events with a `sessionRef`: one session, or a page of a scope's or one subject's sessions, newest `startTs` first, with `startTs` in an optional inclusive range. `numItems` is clamped to 1,000 like `list`. New types `SessionView` and `SessionPage`. Before, these rows were written and closed by the crons but nothing could read them.
- Two `sessions` indexes, `by_scope_startTs` and `by_scope_subject_startTs`, for those reads. The next `convex deploy` builds them over existing session rows and waits until they are built. If the `sessions` table has 100,000 or more rows (0.2.0 kept every session row), Convex CLI 1.47 and later stop the deploy to confirm the backfill: it asks in a terminal and fails in CI unless you pass `--skip-large-indexes-check` (Convex 1.45 and 1.46 do not run this check and reject that flag). Rolling back to 0.2.0 deletes both indexes; with 100,000 or more rows the CLI asks to confirm and fails in CI unless you pass `--allow-deleting-large-indexes` (Convex 1.47 and later also accept `--skip-large-indexes-check`). Session rows that 0.3.0's `prune` deleted do not come back after a rollback.

### Fixed

- `distribution` reads at most 30,000 events (was 50,000), so a large range returns `truncated: true` instead of failing on Convex's 32,000-document read limit.
- `funnel` reads each distinct step name once, at most 30,000 events in total shared equally between them: 10,000 per step with 2 names, 9,999 with 3, 7,499 with 4. Before, every step read up to 10,000 events, so a funnel of 4 or more steps could fail on Convex's 32,000-document read limit; now it returns `truncated: true`. From 3 distinct step names each step reads fewer than 10,000 events, so it can be `truncated` earlier than on 0.2.0.
- `backfill` reads at most 30,000 events (was 50,000), so a name with 30,001 to 50,000 retained events now throws `backfill requires at most 30000 retained events; existing rollups were preserved`. It also throws a new plain `Error`, `backfill would read or write too many rollup rows for one mutation; existing rollups were preserved`, before changing anything, when the rollup rows it deletes plus inserts would pass 15,000 or the events plus existing rollup rows would pass 30,000 reads, instead of failing on Convex's read or write limits.
- `prune` now also deletes closed sessions whose last event is older than `retentionDays`; before, session rows were kept forever. A `sessionRef` seen again after that starts a new session with `seq` 0.
- `backfill` no longer merges two rollup rows when a dimension name or value contains `|`.
- `funnel` no longer counts one event for two steps when a step name repeats (for example `view` then `view`).
- `parseUserAgent` (`/web`) buckets `device` in linear time. Before, a long user agent with many `android` (for example `"android"` repeated 50,000 times) took seconds, because the mobile and tablet regexes backtracked quadratically. Every user agent gets the same bucket as before.
- Docs: rollup buckets and range rounding use UTC day, hour and minute boundaries.
- ROADMAP: matches the releases on npm (0.1.0 and 0.2.0 stable, 0.3.0 next) and no longer names a pinned 0.1.0, `@convex-dev/aggregate`, an MCP package or a demo folder that do not exist.

### Changed

- Internal: privacy check gives the same result on macOS as on Linux (unsupported pattern forms are refused instead of silently missing); scripts run on macOS bash 3.2; CI fails red on an invalid private-pattern secret line.

### Deprecated

- `configure`'s `sampleRate` option: it is stored but ignored (`track` uses the client's `sampleRate`), and it will be removed or applied in a future major. It is marked `@deprecated` in the types; behavior is unchanged.

## [0.2.0] - 2026-11-29

**Breaking:** this release changes behaviour for invalid input: calls that `0.1.0` accepted with
`NaN` or infinite numbers, empty strings (on writes, reads and `backfill`), strings over 512
characters in the fields a write stores in index keys, non-positive or non-integer limits, blank
or malformed `list` cursors, or `configSet` values that `configure` would refuse now throw typed
`ConvexError` codes (see **Changed**), and the REST routes answer them with
`400`; non-scalar REST `props` return `400` instead of failing unhandled. Hosts that passed such
input must handle these errors before upgrading from `^0.1.0`. Node 20 or later is required.
The next `convex deploy` also builds the new indexes (see **Changed**) over existing rows, which
takes longer on large `rollups` and `subjects` tables.

**Breaking:** five reads now return an object that carries `truncated: boolean`:
`metric` → `{ count, truncated }`, `top` → `{ rows, truncated }`, `timeseries` →
`{ points, truncated }`, `funnel` → `{ steps, truncated }` and `retention` →
`{ cohorts, truncated }` (component queries and `AnalyticsClient` methods alike). Read
`(await analytics.metric(ctx, name)).count`, `(await analytics.top(ctx, name, dim)).rows`,
`(await analytics.timeseries(ctx, name, opts)).points`,
`(await analytics.funnel(ctx, steps, opts)).steps` and
`(await analytics.retention(ctx, opts)).cohorts`, and update host query `returns` validators to
match. The React hooks follow: `useMetric` returns `MetricResult` (`{ count, truncated }`),
`useTop` returns `TopResult` (`{ rows, truncated }`) and `useTimeseries` returns
`TimeseriesResult` (`{ points, truncated }`), so the host query you pass must return that shape.
REST `GET /top` now answers `{ rows, truncated }` and `GET /timeseries` `{ points, truncated }`
instead of a bare array: read `body.rows` and `body.points`. `GET /metric` keeps `name` and
`count` and adds `truncated`; `uniques` (and `GET /uniques`) and `distribution` add `truncated`
to their existing objects, so add `truncated: v.boolean()` to any host `returns` validator that
passes their result through.

**Breaking:** the component no longer mounts the `@convex-dev/aggregate` child. The next deploy
prints `Unmounted component analytics/aggregate` and `Unmounted component
analytics/aggregate/batchWorker` (with your mount name in place of `analytics`) and succeeds;
your events, rollups, counters and `track` keep working with no migration. Convex keeps the old
child's tables (`btree`, `btreeNode`, `pendingOperations`, `deadLetterOperations`, and
`workers` / `workerState` of its `batchWorker`) and their rows, unmounted: nothing reads or
writes them, and `0.1.0` had stored one B-tree entry per tracked event there. Hosts need do
nothing; delete that data yourself if you do not want to keep it.

### Added

- Bounded reads with a `truncated` flag: `metric` (every rollup path; the unfiltered lifetime
  counter is unchanged and always `truncated: false`), `top` and `timeseries` read at most
  10,000 rollup rows (`top` without range bounds reads only the requested dimension's rows;
  `timeseries` reads one row per bucket, oldest first, so a cut keeps complete older buckets and
  leaves out newer ones), `uniques` reads at most 10,000 subjects, newest last-seen first (when
  cut, `wau`, `mau` and `trend` are lower bounds and `dau` averages only the buckets returned),
  and `funnel` (10,000 events per step), `retention` (10,000 subjects) and `distribution`
  (50,000 events) keep their caps. Each read takes one row past its cap, so `truncated` is
  `true` only when more rows exist, never when exactly the cap matched. `list` clamps
  `numItems` to 1,000 (no error; the cursor keeps paging). New types `MetricResult`,
  `TopResult`, `TimeseriesResult`, `FunnelResult` and `RetentionResult`.
- The npm package now ships the user docs (`docs/*.md`), `llms.txt` and `CHANGELOG.md`, so
  `node_modules/@vllnt/convex-analytics/` holds docs that match the installed version.
  `llms.txt` links to them with relative paths.
- Export `./convex.config.js` (same target as `./convex.config`), which the Convex Components
  Directory preflight requires alongside `./_generated/component.js`.
- Rewritten README for coding agents: when to use, a complete quick start, a table of every
  export of every entry point, common tasks, every error code and message with its fix, limits
  and caps, and compatibility. New `docs/react.md`; every export has a TSDoc summary and a
  reference heading.

### Fixed

- Reject clearly invalid input with typed `ConvexError` codes (`EMPTY_STRING`,
  `INVALID_TIMESTAMP`, `INVALID_SAMPLE_RATE`, `INVALID_PROP_VALUE`, `INVALID_PROP_KEY`,
  `INVALID_COUNT`, `INVALID_CURSOR`, `INVALID_BUCKETS`, `INVALID_CONFIG`): `NaN` or infinite
  `ts`, range bounds, `sampleRate` and number props; empty `scope`, `name`, `subjectRef`,
  `sessionRef`, `dedupeKey`, dimensions and config keys; prop keys Convex cannot store;
  non-scalar REST `props` values; non-positive or non-integer `limit`, `periods` and
  `numItems`; non-finite `distribution` buckets; and empty, blank or malformed `list` cursors.
  A negative `top` limit used to return all but the last rows; a `NaN` or infinite `ts` used to
  create a `NaN` or infinite rollup bucket.
- `configure` rejects non-positive `retentionDays` and `sessionIdleMs`, which would otherwise
  make `prune` delete every event or `closeSessions` close every session.
- Inherited keys such as `constructor` are no longer rolled up as dimensions.
- A dimension or granularity listed twice in `dimensions` / `granularities` (in `track`, the
  client config, `POST /track` or `backfill`) no longer counts one event several times; each
  distinct entry is used once.
- `configSet` no longer stores a `retentionDays`, `sessionIdleMs` or `sampleRate` value that
  `configure` would reject (for example `retentionDays: "0"`, after which the next `prune`
  deleted every raw event in the scope). The `prune` and `closeSessions` crons also ignore a
  stored value that is not a positive finite number and use the default, so a row written by an
  earlier version cannot wipe data.
- `metric`, `top`, `timeseries`, `uniques`, `funnel`, `retention`, `distribution`, `list` and
  `backfill` reject empty strings with `EMPTY_STRING`, as the writes do; they used to return
  `0` or empty results, and `backfill` with `dimensions: [""]` dropped every dimension rollup.
- `list` no longer skips events that share a `ts` at a page edge: the cursor now carries the
  event's `_creationTime` as a tie-break, so paging returns every event exactly once. A
  `cursor: ""` no longer restarts from the newest page.
- The REST routes return `400 { error, code }` for typed input errors, including nested `props`
  values and blank or non-numeric `from`, `to` or `limit` (which used to be misread silently),
  and `400 { error }` for non-object bodies and malformed `dimensions` / `granularities` /
  `props`; a malformed stored `apiKeys` value returns `500` with a clear message instead of an
  unhandled exception.
- Add `.js` extensions to every relative import in `src/` so `@vllnt/convex-analytics/test`
  type-checks under `moduleResolution: nodenext`.
- The package build can no longer ship stale or missing `README.md`, `LICENSE`, `llms.txt` or
  `docs/` after a root doc change.

### Changed

- `list` returns at most 1,000 events per page: a larger `numItems` is clamped, not refused.
  A host that reads a single page gets fewer events; keep paging with `continueCursor`.
- Calls that now throw for input they accepted before; handle `data.code` or fix the input:
  - `track` with an empty `scope`, `name`, `subjectRef`, `sessionRef`, `dedupeKey` or
    `dimensions` entry (`EMPTY_STRING`), a `NaN` or infinite `ts` (`INVALID_TIMESTAMP`), a
    `sampleRate` outside `0..1` (`INVALID_SAMPLE_RATE`) or a `NaN` or infinite number prop
    (`INVALID_PROP_VALUE`): omit the field or pass a valid value;
  - `configure` with an empty `scope` (`EMPTY_STRING`), a `retentionDays` or `sessionIdleMs`
    that is not a positive finite number (`INVALID_CONFIG`), or a `sampleRate` outside `0..1`
    (`INVALID_SAMPLE_RATE`): pass a valid value or omit it;
  - `configSet` with an empty `scope` or `key` (`EMPTY_STRING`), or an invalid `retentionDays`,
    `sessionIdleMs` or `sampleRate` value (`INVALID_CONFIG`): store what `configure` accepts,
    or call `configure`;
  - `track` (`POST /track` answers `400`; a long `scope` there usually gets `401` first, because
    its `apiKeys` row cannot be stored), `configSet` and `configure` with a capped
    field over 512 characters (`STRING_TOO_LONG`): shorten or hash the value; rows stored earlier
    with longer values stay readable, but `track`, `configSet` and `configure` for them now throw.
    The capped fields are `scope`, `name`, `subjectRef`, `sessionRef`, `dedupeKey`, `dimensions`
    entries and config keys, counted in Unicode code points;
  - reads with an empty `scope`, `name`, `dimension`, `where.dim`, `funnel` step or
    `distribution` `measure`, and `backfill` with an empty `scope`, `name` or `dimensions` entry
    (`EMPTY_STRING`): pass a non-empty value;
  - reads with `NaN` or infinite `range` / `cohortRange` bounds (`INVALID_TIMESTAMP`), a `top`
    `limit`, `retention` `periods` or `list` `numItems` that is not a positive integer
    (`INVALID_COUNT`), or non-finite `distribution` `buckets` (`INVALID_BUCKETS`): pass finite
    values and positive integers;
  - `list` with a `cursor` that is `""`, blank or malformed (`INVALID_CURSOR`): pass `null` for
    the first page, then the previous `continueCursor`. A bare-timestamp cursor from an earlier
    version still works;
  - REST: blank or non-numeric `from`, `to` or `limit`, and a non-null `granularities` that is
    not an array of `minute` / `hour` / `day`, now return `400` (they used to be misread
    silently or, for an unknown granularity, fail with `500`): send valid values.
- `list` `continueCursor` is now `<ts>:<_creationTime>` (was `<ts>`); treat it as opaque and
  pass it back unchanged.
- Node: `engines.node` is now `>=20` (was `>=18`), because `convex` 1.45.0, the lowest version
  of the `convex` peer range, requires Node 20 or later.
- `convex` is now a required peer dependency (range still `^1.45.0`) and no longer also a
  runtime dependency, so a host on an older `convex` 1.x no longer gets a second, nested copy.
  The test suite runs on `convex` 1.51.0, and the README and docs examples are type-checked
  against 1.45.0.
- Dependencies since `0.1.0`: `@convex-dev/rate-limiter` `^0.3.2` → `^0.4.3` (its component adds a
  `pendingUpdates` table and mounts its own `batchWorker` child, both created on deploy) and
  `@convex-dev/sharded-counter` `^0.2.1` → `^0.2.4`.
- Reads touch less data: `metric`, `top` and `timeseries` read only the requested series in the
  requested range (`rollups.by_scope_name_dim_val` is replaced by
  `by_scope_name_gran_dim_val_bucket`), and `uniques` reads only subjects active in range
  through a new `subjects.by_scope_lastSeen` index.
- `track` no longer writes to the `@convex-dev/aggregate` child: no query read it. One fewer
  component call and B-tree write per tracked event.
- Drop the unused `events.by_scope_subject_ts`, `events.by_scope_session_ts` and
  `sessions.by_scope_lastTs` indexes (2 fewer index writes per event, 1 fewer per session write).
- Docs: Limits and gotchas now state that write throughput per `(scope, name)` is limited by
  shared rollup, counter and rate-limit rows (parallel bursts can fail with an optimistic
  concurrency error, `500` on `POST /track`, and the event is not stored; retry), that Convex's
  per-function read and time limits can end `funnel`, `retention`, `distribution` and
  `backfill` before their caps. The
  docs name the crons (`analytics:prune-events`, `analytics:close-sessions`), say the rate limit
  is per `(scope, sessionRef)`, list each method's errors, document the `scopes` table (six tables,
  not five) and the `(scope, name)` key of the sharded counter, and add an input-error table,
  PII guidance and a statement that the component never logs event data. Web-preset examples
  spread the readonly `webDimensions` tuple (`dimensions: [...webDimensions]`) so they
  type-check.
- Package metadata: `homepage` is https://oss.vllnt.com/packages/convex-analytics.
- Stable versions are published only from a `vX.Y.Z` tag on `main` with npm provenance; every
  push to `main` publishes a canary build under the `canary` dist-tag.
- Internal: CI (privacy-guard actions pinned to commit SHAs), tests, release workflow (SHA-pinned
  actions) and tooling (pnpm 10, 7-day release-age gate, dependency overrides); the changelog now
  lives in `packages/convex-analytics/`; pnpm through Corepack, no install-time `npx` download.

### Removed

- The `@convex-dev/aggregate` child component and dependency (nothing read or wrote it), and
  with it `@convex-dev/batch-worker` 0.3.3 and `convex-helpers` 0.1.128. `react` is no longer
  pulled in as a required peer for backend-only hosts. `@convex-dev/rate-limiter` still depends
  on `@convex-dev/batch-worker` 0.3.5 and `convex-helpers`.
- The repository's `llms-full.txt` bundle; use `llms.txt`.
- `dist/test.*` from the package: an unused build of `src/test.ts`. `./test` is unchanged.

### Security

- Docs no longer claim the React hooks are scope-gated: access control and `scope` belong to the
  host query each hook is given.

## [0.1.0] - 2026-09-01

First stable release (the earlier `0.1.0-canary.*` builds were published from June 2026).
The component is a **generic, domain-neutral** analytics core —
the earlier web-locked draft was replaced before any public release, so the generic rebuild
is folded into this single `0.1.0` entry.

### Added

- **Generic core** — free-string event `name`, opaque `subjectRef` / `sessionRef`, host-typed
  scalar `props` (no `v.any()`), and host-declared `dimensions`. Zero hardcoded domain.
- **Rollup-on-write** — counts are incremented as events land, so `metric` / `top` /
  `timeseries` read in O(1) (backed by `@convex-dev/aggregate` + `@convex-dev/sharded-counter`).
- **Verb set** — `track`, `metric`, `top`, `timeseries`, `uniques`, `funnel`, `retention`,
  `distribution`, `list`, `configure`; all generic across any event / dimension / domain.
- **Distribution** — `distribution(name, measure, { buckets })` is a histogram over a numeric
  `props` measure (declared upper-bound bins + overflow, with `count` / `sum`), computed from
  raw events in range (index-backed, bounded).
- **Granularities** — `minute` / `hour` / `day` rollup buckets (`minute` opt-in for short live
  windows), end-to-end through `track`, the read verbs, and the REST routes.
- **Config surface** — `scope`, `dimensions`, `granularities`, `retentionDays`, `sampleRate`,
  `sessionIdleMs`, `propsValidator`; sensible defaults, zero config required. Config is
  applied (not ignored) — `dimensions` / `granularities` / `sampleRate` per call, retention /
  sampling / idle persisted for the crons via `configure`.
- **Opaque `scope` partition** on every table, mutation, and query for multi-tenant isolation.
- **Per-session rate limiting, dedupe, and sampling** built into `track`.
- **Schema** — five sandboxed tables (events, rollups, subjects, sessions, config); raw events
  TTL-pruned, rollups kept forever.
- **Crons** — daily `prune` (raw-event TTL) and `closeSessions` (idle close), idempotent;
  plus a `backfill` mutation to re-derive rollups.
- **Web preset** — opt-in `@vllnt/convex-analytics/web`: `webDimensions`, `parseUserAgent`,
  `geoFromHeaders`, `trackPageview`. The generic core carries no web fields.
- **React hooks** — optional `@vllnt/convex-analytics/react`: `useMetric`, `useTop`,
  `useTimeseries`, `useUniques` over the host's re-exported aggregate query refs.
- **REST API** — five generic `x-api-key`-authed routes (/track, /metric, /top, /timeseries,
  /uniques), timing-safe key comparison.
- **Testing** — `@vllnt/convex-analytics/test` export for convex-test, registering the child
  components so `track` is exercised end-to-end.

### Fixed (since the first canary)

- Register automatic session-closing and event-retention cron jobs, including zero-config scopes.
- Seek expired events by `(scope, ts)`, page scope discovery, and bound/reschedule maintenance at
  500 rows per transaction.
- Preserve valid rollups when backfill input exceeds its supported 50,000-event bound instead of
  deleting them and silently rebuilding from truncated input.
- Count funnel subjects through later valid repeated steps, isolate rate limits and counters with
  collision-safe tuple keys, and reopen sessions without moving `lastTs` backward.

### Changed (since the first canary)

- Treat Convex `_generated` output as CLI-owned, exclude it from formatting, and expose a
  dedicated codegen script.
- Adopt the stable v2 vllnt toolchain, TypeScript 7 validation, Convex 1.45,
  `convex-test` 0.0.56, and the latest compatible direct dependencies.
- Use explicit table names for Convex database patch/delete operations.
