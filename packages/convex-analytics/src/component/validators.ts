import { ConvexError, v } from "convex/values";

/** A single property value — string, number, boolean, or null. No nested objects/arrays. */
export const scalarValidator = v.union(
  v.string(),
  v.number(),
  v.boolean(),
  v.null(),
);

/** Event properties: a flat record of scalar values. The generic, typed default — never `v.any()`. */
export const propsValidator = v.record(v.string(), scalarValidator);

/** A time range in epoch millis. */
export const rangeValidator = v.object({
  from: v.optional(v.number()),
  to: v.optional(v.number()),
});

/** A dimension filter: count only events whose `dim` prop equals `val`. */
export const whereValidator = v.object({
  dim: v.string(),
  val: scalarValidator,
});

/** Rollup bucket granularity. `minute` is opt-in for short live windows. */
export const granularityValidator = v.union(
  v.literal("minute"),
  v.literal("hour"),
  v.literal("day"),
);

/** Array of granularities (the `granularities` config, shared by `track` + `backfill`). */
export const granularitiesValidator = v.array(granularityValidator);

/** A raw event as returned by reads. */
export const eventView = v.object({
  _creationTime: v.number(),
  _id: v.string(),
  dedupeKey: v.optional(v.string()),
  name: v.string(),
  props: propsValidator,
  scope: v.string(),
  seq: v.number(),
  sessionRef: v.optional(v.string()),
  subjectRef: v.optional(v.string()),
  ts: v.number(),
});

/** `metric` result: the count, and whether a read cap cut it short. */
export const metricView = v.object({
  count: v.number(),
  truncated: v.boolean(),
});

/** A `(value, count)` pair for `top` breakdowns. */
export const topRow = v.object({ count: v.number(), value: v.string() });

/** `top` result: ranked rows, and whether a read cap cut them short. */
export const topView = v.object({
  rows: v.array(topRow),
  truncated: v.boolean(),
});

/** A `(bucket, count)` pair for `timeseries`. */
export const timeseriesPoint = v.object({
  bucket: v.number(),
  count: v.number(),
});

/** `timeseries` result: points oldest bucket first, and whether a read cap left out newer buckets. */
export const timeseriesView = v.object({
  points: v.array(timeseriesPoint),
  truncated: v.boolean(),
});

/** DAU/WAU/MAU rollup of distinct subjects, and whether a read cap left out older subjects. */
export const uniquesView = v.object({
  dau: v.number(),
  mau: v.number(),
  trend: v.array(v.object({ bucket: v.number(), uniques: v.number() })),
  truncated: v.boolean(),
  wau: v.number(),
});

/** A single funnel step result. */
export const funnelStep = v.object({
  count: v.number(),
  name: v.string(),
  rate: v.number(),
});

/** `funnel` result: one row per step, and whether a read cap cut a step short. */
export const funnelView = v.object({
  steps: v.array(funnelStep),
  truncated: v.boolean(),
});

/** A single retention cohort row. */
export const retentionCohort = v.object({
  cohort: v.number(),
  retained: v.array(v.number()),
  size: v.number(),
});

/** `retention` result: cohorts, and whether a read cap cut the subjects short. */
export const retentionView = v.object({
  cohorts: v.array(retentionCohort),
  truncated: v.boolean(),
});

/** Paginated raw-event page (Convex pagination result shape). */
export const eventPage = v.object({
  continueCursor: v.string(),
  isDone: v.boolean(),
  page: v.array(eventView),
});

/**
 * A session as returned by `session` / `sessions`. `startTs` is the `ts` of its first tracked
 * event, `lastTs` the latest `ts`, `endTs` is set once `closeSessions` closed it (absent while
 * open), and `subjectRef` is the latest one tracked with it.
 */
export const sessionView = v.object({
  endTs: v.optional(v.number()),
  eventCount: v.number(),
  lastTs: v.number(),
  scope: v.string(),
  sessionRef: v.string(),
  startTs: v.number(),
  subjectRef: v.optional(v.string()),
});

/** Paginated session page (Convex pagination result shape). */
export const sessionPage = v.object({
  continueCursor: v.string(),
  isDone: v.boolean(),
  page: v.array(sessionView),
});

/** A single histogram bin: events whose measure falls at or below `upper`. */
export const distributionBin = v.object({
  count: v.number(),
  upper: v.number(),
});

/** Histogram of a numeric measure: ascending upper-bound bins + an overflow bucket. */
export const distributionView = v.object({
  bins: v.array(distributionBin),
  count: v.number(),
  overflow: v.number(),
  sum: v.number(),
  truncated: v.boolean(),
});

/** Stable machine-readable codes carried in `ConvexError.data.code`. */
export type AnalyticsErrorCode =
  | "EMPTY_STRING"
  | "INVALID_BUCKETS"
  | "INVALID_CONFIG"
  | "INVALID_COUNT"
  | "INVALID_CURSOR"
  | "INVALID_PROP_KEY"
  | "INVALID_PROP_VALUE"
  | "INVALID_SAMPLE_RATE"
  | "INVALID_TIMESTAMP"
  | "STRING_TOO_LONG";

/** Typed input error: `ConvexError` whose data is `{ code, message }`. */
export function invalidInput(
  code: AnalyticsErrorCode,
  message: string,
): ConvexError<{ code: AnalyticsErrorCode; message: string }> {
  return new ConvexError({ code, message });
}

/** Reject an empty string. `undefined` (an omitted optional field) passes. */
export function assertNonEmpty(field: string, value: string | undefined): void {
  if (value === "") {
    throw invalidInput("EMPTY_STRING", `${field} must not be empty`);
  }
}

/** Longest string a write accepts in a capped field, in characters (Unicode code points). */
const REF_LENGTH_CAP = 512;

/**
 * Reject a string over 512 characters (Unicode code points) on a write path: `scope`, `name`,
 * refs, `dedupeKey`, dimensions and config keys land in index keys and rollup rows.
 * `undefined` passes. Reads and `backfill` skip this check, so rows stored earlier with a
 * longer value stay readable.
 */
export function assertRefLength(
  field: string,
  value: string | undefined,
): void {
  if (
    value !== undefined &&
    value.length > REF_LENGTH_CAP &&
    Array.from(value).length > REF_LENGTH_CAP
  ) {
    throw invalidInput(
      "STRING_TOO_LONG",
      `${field} must be at most ${REF_LENGTH_CAP} characters (Unicode code points)`,
    );
  }
}

/** Reject NaN and +/-Infinity epoch-millis values. `undefined` passes. */
export function assertFiniteTs(field: string, value: number | undefined): void {
  if (value !== undefined && !Number.isFinite(value)) {
    throw invalidInput("INVALID_TIMESTAMP", `${field} must be a finite number`);
  }
}

/** Reject non-finite `from` / `to` bounds of an optional range. */
export function assertRange(
  range: undefined | { from?: number; to?: number },
): void {
  assertFiniteTs("range.from", range?.from);
  assertFiniteTs("range.to", range?.to);
}

/** Reject anything but a positive integer. `undefined` passes. */
export function assertCount(field: string, value: number | undefined): void {
  if (value !== undefined && !(Number.isInteger(value) && value > 0)) {
    throw invalidInput("INVALID_COUNT", `${field} must be a positive integer`);
  }
}

/** Reject a sample rate that is not a finite number in `[0, 1]`. `undefined` passes. */
export function assertSampleRate(value: number | undefined): void {
  if (value !== undefined && !(value >= 0 && value <= 1)) {
    throw invalidInput(
      "INVALID_SAMPLE_RATE",
      "sampleRate must be a number between 0 and 1",
    );
  }
}

/** Reject a config value that is not a positive finite number (`retentionDays`, `sessionIdleMs`). */
export function assertPositiveConfig(
  field: string,
  value: number | undefined,
): void {
  if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
    throw invalidInput(
      "INVALID_CONFIG",
      `${field} must be a positive finite number`,
    );
  }
}

/**
 * Reject a `configSet` value for a key that `configure` owns when `configure` would reject it,
 * so the crons never read a value `configure` refuses. Other keys are stored as given.
 */
export function assertConfigValue(key: string, value: string): void {
  const n = value.trim() === "" ? Number.NaN : Number(value);
  if (key === "retentionDays" || key === "sessionIdleMs") {
    assertPositiveConfig(key, n);
  } else if (key === "sampleRate" && !(n >= 0 && n <= 1)) {
    throw invalidInput(
      "INVALID_CONFIG",
      "sampleRate must be a number between 0 and 1",
    );
  }
}

/** Convex field names: 1-1024 printable ASCII characters, not starting with `$` (or empty). */
const PROP_KEY = /^(?!\$)[\u0020-\u007E]{0,1024}$/;

/**
 * Reject NaN / +/-Infinity numbers and prop keys Convex cannot store (non-ASCII, control
 * characters, leading `$`, over 1024 characters). Convex rejects bad keys before a mutation
 * runs, so the key check matters for callers that validate first, such as the HTTP route.
 */
export function assertProps(props: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(props)) {
    if (!PROP_KEY.test(key)) {
      throw invalidInput(
        "INVALID_PROP_KEY",
        "props keys must be printable ASCII, at most 1024 characters, and not start with $",
      );
    }
    if (value !== null && typeof value === "object") {
      throw invalidInput(
        "INVALID_PROP_VALUE",
        `props.${key} must be a scalar, not an object or array`,
      );
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw invalidInput(
        "INVALID_PROP_VALUE",
        `props.${key} must be a finite number`,
      );
    }
  }
}
