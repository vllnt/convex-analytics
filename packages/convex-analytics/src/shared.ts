/** Shared pure helpers + types for the generic analytics component. */

/** A single property value. */
export type Scalar = boolean | null | number | string;

/** Event properties: a flat record of scalar values. */
export type Props = Record<string, Scalar>;

/** Rollup bucket granularity. `minute` is opt-in for short live windows. */
export type Granularity = "day" | "hour" | "minute";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Bucket size in millis for a granularity. */
export function bucketSize(granularity: Granularity): number {
  if (granularity === "minute") return MINUTE_MS;
  return granularity === "hour" ? HOUR_MS : DAY_MS;
}

/** Truncate an epoch-millis timestamp to the start of its `granularity` bucket. */
export function bucketStart(ts: number, granularity: Granularity): number {
  const size = bucketSize(granularity);
  return Math.floor(ts / size) * size;
}

/** Serialize a string tuple without delimiter collisions. */
export function tupleKey(...parts: string[]): string {
  return JSON.stringify(parts);
}

/** Coerce a scalar prop value to the string form used as a rollup `val` key. */
export function valueKey(value: Scalar): string {
  return value === null ? "null" : String(value);
}
