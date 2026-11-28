# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-11-28

This release changes behaviour for invalid input: calls that `0.1.0` accepted with `NaN` or
infinite numbers, empty strings (on writes, reads and `backfill`), out-of-range limits, blank
or malformed `list` cursors, or `configSet` values that `configure` would refuse now throw typed
`ConvexError` codes (see **Fixed** and **Changed**), and the REST routes answer them with `400`;
non-scalar REST `props` return `400` instead of failing unhandled. Hosts that passed such input
must handle these errors before upgrading from `^0.1.0`. Node 20 or later is required. The next `convex deploy` also builds the new indexes (see **Changed**
and **Fixed**) over existing rows, which takes longer on large `rollups` and `subjects` tables.

### Added

- The npm package now ships the user docs (`docs/*.md`), `llms.txt` and `CHANGELOG.md`, so
  `node_modules/@vllnt/convex-analytics/` holds docs that match the installed version.
  `llms.txt` links to them with relative paths. `pnpm test:package` (run in CI) installs the
  packed tarball and fails when a required file is missing, an internal file ships, or a
  relative link does not resolve.
- Export `./convex.config.js` (same target as `./convex.config`), which the Convex Components
  Directory preflight requires alongside `./_generated/component.js`.
- Rewritten README for coding agents: when to use, a complete quick start, a table of every
  export of every entry point, common tasks, every error code and message with its fix, limits
  and caps, and compatibility. New `docs/react.md`; every export has a TSDoc summary and a
  reference heading. `pnpm test:package` now also checks this documentation contract and
  type-checks every README and docs example against the packed package and `convex` 1.45.0.

### Fixed

- Reject clearly invalid input with typed `ConvexError` codes (`EMPTY_STRING`,
  `INVALID_TIMESTAMP`, `INVALID_SAMPLE_RATE`, `INVALID_PROP_VALUE`, `INVALID_PROP_KEY`,
  `INVALID_COUNT`, `INVALID_CURSOR`, `INVALID_BUCKETS`, `INVALID_CONFIG`): `NaN` or infinite
  `ts`, range bounds, `sampleRate` and number props; empty `scope`, `name`, `subjectRef`,
  `sessionRef`, `dedupeKey`, dimensions and config keys; non-scalar REST `props` values; non-positive or
  non-integer `limit`, `periods` and `numItems`; and empty, blank or malformed `list` cursors. A negative
  `top` limit used to return all but the last rows; non-finite timestamps used to create `NaN`
  rollup buckets.
- `configure` rejects non-positive `retentionDays` and `sessionIdleMs`, which would otherwise
  make `prune` delete every event.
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
  values and non-numeric `from`, `to` or `limit` (blank or malformed values used to widen the
  range silently), and `400 { error }` for non-object bodies and malformed `dimensions` /
  `granularities` / `props`; a malformed stored `apiKeys` value returns `500` with a clear
  message instead of an unhandled exception.
- `metric`, `top` and `timeseries` read only the rollup buckets in the requested range, and
  `uniques` reads only subjects active in range through a new `by_scope_lastSeen` index.
- Add `.js` extensions to every relative import in `src/` so `@vllnt/convex-analytics/test`
  type-checks under `moduleResolution: nodenext`.
- `convex` is declared only as a (now required) peer dependency, no longer also as a runtime
  dependency, so a host on `convex` 1.45 to 1.47 no longer gets a second, nested `convex` copy.
- The package build's turbo cache now covers the docs it copies from the repo root, so a build
  can no longer ship stale or missing `README.md`, `LICENSE`, `llms.txt` or `docs/` after a root
  doc change or a cache hit. `pnpm lint` checks this with a turbo dry run.

### Changed

- Calls that now throw for input they accepted before; handle `data.code` or fix the input:
  - empty-string `scope`, `name`, `dimension`, `where.dim`, `funnel` step or `distribution`
    `measure` on reads, and empty `scope`, `name` or `dimensions` entries on `backfill`
    (`EMPTY_STRING`): pass a non-empty value;
  - `configSet` with an invalid `retentionDays`, `sessionIdleMs` or `sampleRate` value
    (`INVALID_CONFIG`): store what `configure` accepts, or call `configure`;
  - `list` with a `cursor` that is `""`, blank or malformed (`INVALID_CURSOR`): pass `null` for
    the first page, then the previous `continueCursor`. A bare-timestamp cursor from an earlier
    version still works.
- Node: `engines.node` is now `>=20` (was `>=18`), because `convex` 1.45.0, the lowest version
  of the `convex` peer range, requires Node 20 or later.
- Docs: Limits and gotchas now state that write throughput per `(scope, name)` is limited by
  shared rollup rows (parallel bursts can fail with an optimistic concurrency error, and the
  event is not stored), and that Convex's per-function read and time limits can end `funnel`,
  `retention`, `distribution` and `backfill` before their caps. The docs name the crons
  (`analytics:prune-events`, `analytics:close-sessions`), say the rate limit is per
  `(scope, sessionRef)`, and list each method's errors.
- Tests: regression tests for each fix, plus tests for the caps, crons, `./test`, REST results
  and hook states.
- `track` no longer writes to the `@convex-dev/aggregate` child: no query read it. One fewer
  component call and B-tree write per tracked event. The child stays mounted.
- Drop the unused `events.by_scope_subject_ts`, `events.by_scope_session_ts` and
  `sessions.by_scope_lastTs` indexes (2 fewer index writes per event, 1 fewer per session write).
- Replace `rollups.by_scope_name_dim_val` with `by_scope_name_gran_dim_val_bucket`. `metric` and
  `timeseries` now read only the requested series instead of every dimension value in the range.
- Release flow: stable versions publish only from a pushed `vX.Y.Z` tag on `main` through
  `.github/workflows/publish.yml` (npm trusted publishing with provenance); actions are pinned
  to commit SHAs. The changelog now lives in `packages/convex-analytics/`.
- Tooling: pnpm 10 with a release-age gate and blocked install scripts; trimmed dependency
  overrides.
- Docs: input-error table, PII guidance, and an explicit statement that the component never
  logs event data.
- Docs match the source: the `scopes` table is documented (six tables, not five), the sharded
  counter is keyed by `(scope, name)`, `convex` is a required peer dependency, and web-preset
  examples spread the readonly `webDimensions` tuple (`dimensions: [...webDimensions]`) so
  they type-check.
- Package metadata: `homepage` is https://oss.vllnt.com/packages/convex-analytics. README adds
  "For coding agents" and "Related packages" sections.
- Release flow: canary publishes on every qualifying push to `main` without a repository-variable
  gate, and a change to the shipped docs, `llms.txt`, README, LICENSE or changelog alone now
  triggers it.
- Dependencies since `0.1.0`: `@convex-dev/rate-limiter` `^0.3.2` → `^0.4.3` (its component adds a
  `pendingUpdates` table, created on deploy), `@convex-dev/aggregate` `^0.3.0` → `^0.3.4` and
  `@convex-dev/sharded-counter` `^0.2.1` → `^0.2.4`. The `convex` peer range stays `^1.45.0`.
  The test suite runs on `convex` 1.51.0; `pnpm test:package` type-checks the README and docs
  examples against 1.45.0; and a consumer app on `convex` 1.45.0 with `react` 18.3.1, run on a
  local Convex backend, passed the quick start, a REST route and the React hooks.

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
