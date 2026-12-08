// eslint-disable-next-line write-good-comments/write-good-comments -- published TSDoc in the .d.ts; rewording it changes the declarations
/**
 * Optional React hooks for `@vllnt/convex-analytics`.
 *
 * Thin, tree-shakeable wrappers over `convex/react`'s `useQuery` for the
 * component's **aggregate** read verbs (metric, timeseries, top, uniques).
 * The backend core installs and runs with zero React — these hooks are an
 * opt-in `./react` entry; `react` is an optional peer dep.
 *
 * The hooks are typed for the aggregate return shapes only. Access control and
 * the `scope` a query reads belong to the host query each hook is given.
 *
 * The component never owns the host's `api`. The host re-exports the analytics
 * query refs from its own Convex functions and passes the matching ref into
 * each hook — these wrappers forward the host's exact args and the reactive
 * return, while pinning the aggregate return type for ergonomics.
 *
 * @packageDocumentation
 */

import type { OptionalRestArgsOrSkip } from "convex/react";
import { useQuery } from "convex/react";
import type { DefaultFunctionArgs, FunctionReference } from "convex/server";

import type {
  Granularity,
  MetricResult,
  Range,
  TimeseriesResult,
  TopResult,
  UniquesView,
  Where,
} from "../client/types.js";

export type {
  Granularity,
  MetricResult,
  Range,
  TimeseriesPoint,
  TimeseriesResult,
  TopResult,
  TopRow,
  UniquesView,
  Where,
} from "../client/types.js";

/** A host-re-exported public analytics query ref returning `R`. */
// eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
type QueryRef<R> = FunctionReference<"query", "public", DefaultFunctionArgs, R>;

/** The args a host's re-exported `metric` query is expected to accept. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface MetricArgs {
  name: string;
  range?: Range;
  scope?: string;
  where?: Where;
}

/** The args a host's re-exported `top` query is expected to accept. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface TopArgs {
  dimension: string;
  limit?: number;
  name: string;
  range?: Range;
  scope?: string;
}

/** The args a host's re-exported `timeseries` query is expected to accept. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface TimeseriesArgs {
  granularity: Granularity;
  name: string;
  range: Range;
  scope?: string;
  where?: Where;
}

/** The args a host's re-exported `uniques` query is expected to accept. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface UniquesArgs {
  granularity: Granularity;
  range: Range;
  scope?: string;
}

/**
 * Reactive total count for an event over a range (optionally filtered).
 *
 * @param ref - The host's re-exported `metric` query reference.
 * @param args - The query args (`{ name, scope?, range?, where? }`), or
 *   `"skip"` to defer until ready. The host ref's own validator is the
 *   contract; {@link MetricArgs} documents the expected shape.
 * @returns `{ count, truncated }`, or `undefined` while loading.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
export function useMetric<Ref extends QueryRef<MetricResult>>(
  ref: Ref,
  ...args: OptionalRestArgsOrSkip<Ref>
): MetricResult | undefined {
  return useQuery(ref, ...args);
}

/**
 * Reactive breakdown — top values of a dimension for an event.
 *
 * @param ref - The host's re-exported `top` query reference.
 * @param args - `{ name, dimension, scope?, range?, limit? }`, or `"skip"`.
 * @returns `{ rows, truncated }`, or `undefined` while loading.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
export function useTop<Ref extends QueryRef<TopResult>>(
  ref: Ref,
  ...args: OptionalRestArgsOrSkip<Ref>
): TopResult | undefined {
  return useQuery(ref, ...args);
}

/**
 * Reactive bucketed counts for an event over a range.
 *
 * @param ref - The host's re-exported `timeseries` query reference.
 * @param args - `{ name, granularity, range, scope?, where? }`, or `"skip"`.
 * @returns `{ points, truncated }`, or `undefined` while loading.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
export function useTimeseries<Ref extends QueryRef<TimeseriesResult>>(
  ref: Ref,
  ...args: OptionalRestArgsOrSkip<Ref>
): TimeseriesResult | undefined {
  return useQuery(ref, ...args);
}

/**
 * Reactive DAU/WAU/MAU + trend from subjects.
 *
 * @param ref - The host's re-exported `uniques` query reference.
 * @param args - `{ range, granularity, scope? }`, or `"skip"`.
 * @returns `{ dau, wau, mau, trend, truncated }`, or `undefined` while loading.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention -- type parameter name is emitted into the published .d.ts
export function useUniques<Ref extends QueryRef<UniquesView>>(
  ref: Ref,
  ...args: OptionalRestArgsOrSkip<Ref>
): undefined | UniquesView {
  return useQuery(ref, ...args);
}
