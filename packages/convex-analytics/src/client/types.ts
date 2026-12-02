import type { Scalar, Props, Granularity } from "../shared.js";

export type { Scalar, Props, Granularity };

/** A time range in epoch millis. */
export interface Range {
  from?: number;
  to?: number;
}

/** Filter a query to events where one dimension equals one value. */
export interface Where {
  dim: string;
  val: Scalar;
}

/** `AnalyticsClient` constructor options. All optional. */
export interface AnalyticsConfig {
  /** Multi-tenant partition. Default `"default"`. */
  scope?: string;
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
  /** Session idle-close timeout in millis. Default `1800000` (30m). Applied only through `configure`. */
  sessionIdleMs?: number;
}

/** Options for a single `track` call. */
export interface TrackOpts<TProps extends Props = Props> {
  subjectRef?: string;
  sessionRef?: string;
  props?: TProps;
  ts?: number;
  /** Override the client's default scope for this event. */
  scope?: string;
  /** Skip if a retained (not yet pruned) event with this key exists in the scope. */
  dedupeKey?: string;
}

/** Outcome of a `track` call. */
export type TrackResult = "tracked" | "dropped" | "duplicate";

/** Result of `metric`. `truncated` is `true` when a read cap left out matching rollup rows. */
export interface MetricResult {
  count: number;
  truncated: boolean;
}

/** A `(value, count)` breakdown row. */
export interface TopRow {
  value: string;
  count: number;
}

/** Result of `top`. `truncated` is `true` when a read cap left out matching rollup rows. */
export interface TopResult {
  rows: TopRow[];
  truncated: boolean;
}

/** A `(bucket, count)` timeseries point. */
export interface TimeseriesPoint {
  bucket: number;
  count: number;
}

/**
 * Result of `timeseries`: points oldest bucket first. `truncated` is `true` when a read cap left
 * out newer buckets; the points returned are still complete.
 */
export interface TimeseriesResult {
  points: TimeseriesPoint[];
  truncated: boolean;
}

/**
 * Distinct-subject counts returned by `uniques`. `truncated` is `true` when a read cap left out
 * the subjects last seen longest ago: `wau`, `mau` and `trend` are then lower bounds.
 */
export interface UniquesView {
  dau: number;
  wau: number;
  mau: number;
  trend: Array<{ bucket: number; uniques: number }>;
  truncated: boolean;
}

/** A funnel step result. */
export interface FunnelStep {
  name: string;
  count: number;
  rate: number;
}

/** Result of `funnel`. `truncated` is `true` when a read cap left out events of a step. */
export interface FunnelResult {
  steps: FunnelStep[];
  truncated: boolean;
}

/** A retention cohort row. */
export interface RetentionCohort {
  cohort: number;
  size: number;
  retained: number[];
}

/** Result of `retention`. `truncated` is `true` when a read cap left out subjects. */
export interface RetentionResult {
  cohorts: RetentionCohort[];
  truncated: boolean;
}

/** A histogram bin: events whose measure is at or below `upper`. */
export interface DistributionBin {
  upper: number;
  count: number;
}

/**
 * Histogram of a numeric measure: bins by ascending upper bound + overflow. `truncated` is `true`
 * when a read cap left out events.
 */
export interface DistributionView {
  bins: DistributionBin[];
  overflow: number;
  count: number;
  sum: number;
  truncated: boolean;
}

/** A raw event as returned by `list`. */
export interface EventView {
  _id: string;
  _creationTime: number;
  scope: string;
  name: string;
  subjectRef?: string;
  sessionRef?: string;
  props: Props;
  ts: number;
  seq: number;
  dedupeKey?: string;
}

/**
 * A session as returned by `session` and `sessions`. Written by `track` for every event with a
 * `sessionRef`.
 */
export interface SessionView {
  scope: string;
  sessionRef: string;
  /** The latest `subjectRef` tracked with this session; absent if none was. */
  subjectRef?: string;
  /** `ts` of the session's first tracked event. */
  startTs: number;
  /** Latest `ts` tracked in the session. */
  lastTs: number;
  /** Set (to `lastTs`) once the close-sessions cron closed the idle session; absent while open. */
  endTs?: number;
  /** Events tracked in the session. */
  eventCount: number;
}

/** A page of sessions. */
export interface SessionPage {
  page: SessionView[];
  isDone: boolean;
  continueCursor: string;
}

/** Convex pagination options. */
export interface PaginationOpts {
  numItems: number;
  cursor: string | null;
}

/** A page of raw events. */
export interface EventPage {
  page: EventView[];
  isDone: boolean;
  continueCursor: string;
}
