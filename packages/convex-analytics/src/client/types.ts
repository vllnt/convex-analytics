import type { Granularity, Props, Scalar } from "../shared.js";

export type { Granularity, Props, Scalar } from "../shared.js";

/** A time range in epoch millis. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface Range {
  from?: number;
  to?: number;
}

/** Filter a query to events where one dimension equals one value. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface Where {
  dim: string;
  val: Scalar;
}

/** `AnalyticsClient` constructor options. All optional. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface AnalyticsConfig {
  /** Prop keys to roll up on (drives rollup-on-write). Default `[]`. */
  dimensions?: string[];
  /** Rollup bucket granularities. Default `["day"]`. */
  granularities?: Granularity[];
  /**
   * Raw-event TTL in days. Default `90`. Applied only through `configure`. Rollups are kept forever
   * unless you run `backfill`: it rebuilds them only from retained raw events, so buckets older
   * than `retentionDays` drop to 0.
   */
  retentionDays?: number;
  /** Sampling rate `0..1`. Default `1`. */
  sampleRate?: number;
  /** Multi-tenant partition. Default `"default"`. */
  scope?: string;
  /** Session idle-close timeout in millis. Default `1800000` (30m). Applied only through `configure`. */
  sessionIdleMs?: number;
}

/** Options for a single `track` call. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions, unicorn/prevent-abbreviations -- interface vs type alias is part of the published .d.ts; published type name; renaming it breaks importers
export interface TrackOpts<TProps extends Props = Props> {
  /** Skip if a retained (not yet pruned) event with this key exists in the scope. */
  dedupeKey?: string;
  props?: TProps;
  /** Override the client's default scope for this event. */
  scope?: string;
  sessionRef?: string;
  subjectRef?: string;
  ts?: number;
}

/** Outcome of a `track` call. */
export type TrackResult = "dropped" | "duplicate" | "tracked";

/** Result of `metric`. `truncated` is `true` when a read cap left out matching rollup rows. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface MetricResult {
  count: number;
  truncated: boolean;
}

/** A `(value, count)` breakdown row. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface TopRow {
  count: number;
  value: string;
}

/** Result of `top`. `truncated` is `true` when a read cap left out matching rollup rows. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface TopResult {
  rows: TopRow[];
  truncated: boolean;
}

/** A `(bucket, count)` timeseries point. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface TimeseriesPoint {
  bucket: number;
  count: number;
}

/**
 * Result of `timeseries`: points oldest bucket first. `truncated` is `true` when a read cap left
 * out newer buckets; the points returned are still complete.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface TimeseriesResult {
  points: TimeseriesPoint[];
  truncated: boolean;
}

/**
 * Distinct-subject counts returned by `uniques`. `truncated` is `true` when a read cap left out
 * the subjects last seen longest ago: `wau`, `mau` and `trend` are then lower bounds.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface UniquesView {
  dau: number;
  mau: number;
  trend: { bucket: number; uniques: number }[];
  truncated: boolean;
  wau: number;
}

/** A funnel step result. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface FunnelStep {
  count: number;
  name: string;
  rate: number;
}

/** Result of `funnel`. `truncated` is `true` when a read cap left out events of a step. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface FunnelResult {
  steps: FunnelStep[];
  truncated: boolean;
}

/** A retention cohort row. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface RetentionCohort {
  cohort: number;
  retained: number[];
  size: number;
}

/** Result of `retention`. `truncated` is `true` when a read cap left out subjects. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface RetentionResult {
  cohorts: RetentionCohort[];
  truncated: boolean;
}

/** A histogram bin: events whose measure is at or below `upper`. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface DistributionBin {
  count: number;
  upper: number;
}

/**
 * Histogram of a numeric measure: bins by ascending upper bound + overflow. `truncated` is `true`
 * when a read cap left out events.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface DistributionView {
  bins: DistributionBin[];
  count: number;
  overflow: number;
  sum: number;
  truncated: boolean;
}

/** A raw event as returned by `list`. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface EventView {
  _creationTime: number;
  _id: string;
  dedupeKey?: string;
  name: string;
  props: Props;
  scope: string;
  seq: number;
  sessionRef?: string;
  subjectRef?: string;
  ts: number;
}

/**
 * A session as returned by `session` and `sessions`. Written by `track` for every event with a
 * `sessionRef`.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface SessionView {
  /** Set (to `lastTs`) once the close-sessions cron closed the idle session; absent while open. */
  endTs?: number;
  /** Events tracked in the session. */
  eventCount: number;
  /** Latest `ts` tracked in the session. */
  lastTs: number;
  scope: string;
  sessionRef: string;
  /** `ts` of the session's first tracked event. */
  startTs: number;
  /** The latest `subjectRef` tracked with this session; absent if none was. */
  subjectRef?: string;
}

/** A page of sessions. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface SessionPage {
  continueCursor: string;
  isDone: boolean;
  page: SessionView[];
}

/** Convex pagination options. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions, unicorn/prevent-abbreviations -- interface vs type alias is part of the published .d.ts; published type name; renaming it breaks importers
export interface PaginationOpts {
  cursor: null | string;
  numItems: number;
}

/** A page of raw events. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface EventPage {
  continueCursor: string;
  isDone: boolean;
  page: EventView[];
}
