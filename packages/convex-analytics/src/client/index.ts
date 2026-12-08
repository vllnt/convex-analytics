import type {
  GenericDataModel,
  GenericMutationCtx,
  GenericQueryCtx,
} from "convex/server";

import type {
  AnalyticsConfig,
  DistributionView,
  EventPage,
  FunnelResult,
  Granularity,
  MetricResult,
  // eslint-disable-next-line unicorn/prevent-abbreviations -- published type name; renaming it breaks importers
  PaginationOpts,
  Props,
  Range,
  RetentionResult,
  SessionPage,
  SessionView,
  TimeseriesResult,
  TopResult,
  // eslint-disable-next-line unicorn/prevent-abbreviations -- published type name; renaming it breaks importers
  TrackOpts,
  TrackResult,
  UniquesView,
  Where,
} from "./types.js";

export type { Granularity, Props, Scalar } from "../shared.js";
export type {
  AnalyticsConfig,
  DistributionBin,
  DistributionView,
  EventPage,
  EventView,
  FunnelResult,
  FunnelStep,
  MetricResult,
  PaginationOpts,
  Range,
  RetentionCohort,
  RetentionResult,
  SessionPage,
  SessionView,
  TimeseriesPoint,
  TimeseriesResult,
  TopResult,
  TopRow,
  TrackOpts,
  TrackResult,
  UniquesView,
  Where,
} from "./types.js";

type MutationCtx = {
  runMutation: GenericMutationCtx<GenericDataModel>["runMutation"];
};
type QueryCtx = { runQuery: GenericQueryCtx<GenericDataModel>["runQuery"] };

// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
interface ComponentApi {
  mutations: {
    configSet: unknown;
    configure: unknown;
    track: unknown;
  };
  queries: {
    configGet: unknown;
    distribution: unknown;
    funnel: unknown;
    list: unknown;
    metric: unknown;
    retention: unknown;
    session: unknown;
    sessions: unknown;
    timeseries: unknown;
    top: unknown;
    uniques: unknown;
  };
}

const DEFAULT_SCOPE = "default";

/**
 * Host-side client for the analytics component: `track` events and read
 * aggregates from Convex queries, mutations and actions.
 *
 * Generic over the host's props shape `TProps` for compile-time typing of
 * `track`. `scope`, `dimensions`, `granularities` and `sampleRate` are stored on
 * the client and sent with every call.
 *
 * @example
 * ```ts
 * const analytics = new AnalyticsClient(components.analytics, {
 *   dimensions: ["plan", "source"],
 *   granularities: ["hour", "day"],
 * });
 * await analytics.track(ctx, "signup", { subjectRef: userId, props: { plan: "pro" } });
 * const { count } = await analytics.metric(ctx, "signup");
 * ```
 *
 * @see https://oss.vllnt.com/packages/convex-analytics
 */
export class AnalyticsClient<TProps extends Props = Props> {
  private readonly component: ComponentApi;
  private readonly scope: string;
  private readonly dimensions: string[];
  private readonly granularities: Granularity[];
  private readonly sampleRate: number;
  private readonly config: AnalyticsConfig;

  constructor(component: unknown, config: AnalyticsConfig = {}) {
    this.component = component as ComponentApi;
    this.config = config;
    this.scope = config.scope ?? DEFAULT_SCOPE;
    this.dimensions = config.dimensions ?? [];
    this.granularities = config.granularities ?? ["day"];
    this.sampleRate = config.sampleRate ?? 1;
  }

  /**
   * Ingest one event: write the raw event, bump the rollup rows and the lifetime counter.
   * Returns `"dropped"` when rate-limited or sampled out, `"duplicate"` when `dedupeKey` matches
   * a retained event in the scope, otherwise `"tracked"`.
   */
  async track(
    ctx: MutationCtx,
    name: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: TrackOpts<TProps> = {},
  ): Promise<TrackResult> {
    return await ctx.runMutation(
      this.component.mutations.track as never,
      {
        dedupeKey: opts.dedupeKey,
        dimensions: this.dimensions,
        granularities: this.granularities,
        name,
        props: opts.props,
        sampleRate: this.sampleRate,
        scope: opts.scope ?? this.scope,
        sessionRef: opts.sessionRef,
        subjectRef: opts.subjectRef,
        ts: opts.ts,
      } as never,
    );
  }

  /**
   * Event count as `{ count, truncated }`. Without `range` and `where`: the lifetime counter
   * (`truncated` is always `false`). With either: the sum of at most 10000 matching `day` rollup
   * rows, oldest first (`0` when `granularities` leaves out `"day"`); `truncated` is `true` when
   * more rows match.
   */
  async metric(
    ctx: QueryCtx,
    name: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { range?: Range; scope?: string; where?: Where } = {},
  ): Promise<MetricResult> {
    return await ctx.runQuery(
      this.component.queries.metric as never,
      {
        name,
        range: opts.range,
        scope: opts.scope ?? this.scope,
        where: opts.where,
      } as never,
    );
  }

  /**
   * Top values of one dimension from at most 10000 `day` rollup rows, by count (`limit` default
   * 20, max 100), as `{ rows, truncated }`; `truncated` is `true` when more rows match.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  async top(
    ctx: QueryCtx,
    name: string,
    dimension: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { limit?: number; range?: Range; scope?: string } = {},
  ): Promise<TopResult> {
    return await ctx.runQuery(
      this.component.queries.top as never,
      {
        dimension,
        limit: opts.limit,
        name,
        range: opts.range,
        scope: opts.scope ?? this.scope,
      } as never,
    );
  }

  /**
   * Per-bucket counts at one granularity as `{ points, truncated }`; only buckets with events are
   * returned. Reads at most 10000 rollup rows (one per bucket), oldest first; `truncated` is `true`
   * when newer buckets are left out (the points returned are complete).
   */
  async timeseries(
    ctx: QueryCtx,
    name: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: {
      granularity: Granularity;
      range: Range;
      scope?: string;
      where?: Where;
    },
  ): Promise<TimeseriesResult> {
    return await ctx.runQuery(
      this.component.queries.timeseries as never,
      {
        granularity: opts.granularity,
        name,
        range: opts.range,
        scope: opts.scope ?? this.scope,
        where: opts.where,
      } as never,
    );
  }

  /**
   * Distinct-subject counts from each subject's last-seen time, among subjects last seen inside
   * `range`: `wau` / `mau` count those last seen within 7 / 30 days before `range.to`; `dau` is the
   * rounded mean of the `trend` buckets, one per `granularity` bucket that has a subject (per hour
   * with `"hour"`); empty buckets are left out of `trend` and of the mean. Reads at most 10000
   * subjects, newest last-seen first; `truncated` is `true` when more match. Then `wau`, `mau` and
   * `trend` are lower bounds (older trend buckets are missing, the oldest one returned may be
   * partial) and `dau` averages only the buckets returned.
   */
  async uniques(
    ctx: QueryCtx,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { granularity: Granularity; range: Range; scope?: string },
  ): Promise<UniquesView> {
    return await ctx.runQuery(
      this.component.queries.uniques as never,
      {
        granularity: opts.granularity,
        range: opts.range,
        scope: opts.scope ?? this.scope,
      } as never,
    );
  }

  /**
   * Ordered step conversion keyed by `subjectRef`, as `{ steps, truncated }`; needs at least 2
   * steps. Reads at most 10000 events per step and 30000 in total; `truncated` is `true` when a
   * step has more. A repeated step name needs a later event each time.
   */
  async funnel(
    ctx: QueryCtx,
    steps: string[],
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { range: Range; scope?: string },
  ): Promise<FunnelResult> {
    return await ctx.runQuery(
      this.component.queries.funnel as never,
      {
        range: opts.range,
        scope: opts.scope ?? this.scope,
        steps,
      } as never,
    );
  }

  /**
   * Cohorts by first-seen bucket, as `{ cohorts, truncated }`; `retained[p]` is the share of the
   * cohort whose last event falls in bucket `p + 1` after the cohort bucket (`periods` capped at
   * 30). Reads at most 10000 subjects; `truncated` is `true` when more match.
   */
  async retention(
    ctx: QueryCtx,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: {
      cohortRange: Range;
      granularity?: Granularity;
      periods: number;
      scope?: string;
    },
  ): Promise<RetentionResult> {
    return await ctx.runQuery(
      this.component.queries.retention as never,
      {
        cohortRange: opts.cohortRange,
        granularity: opts.granularity,
        periods: opts.periods,
        scope: opts.scope ?? this.scope,
      } as never,
    );
  }

  /**
   * Histogram of a numeric measure: ascending upper-bound bins + overflow, from at most 30000
   * events; `truncated` is `true` when more match.
   */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  async distribution(
    ctx: QueryCtx,
    name: string,
    measure: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { buckets: number[]; range?: Range; scope?: string; where?: Where },
  ): Promise<DistributionView> {
    return await ctx.runQuery(
      this.component.queries.distribution as never,
      {
        buckets: opts.buckets,
        measure,
        name,
        range: opts.range,
        scope: opts.scope ?? this.scope,
        where: opts.where,
      } as never,
    );
  }

  /** One page of raw events for an event name, newest first; `numItems` is clamped to 1000. */
  // eslint-disable-next-line max-params -- published positional signature; an options object waits for the next major
  async list(
    ctx: QueryCtx,
    name: string,
    paginationOpts: PaginationOpts,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { scope?: string } = {},
  ): Promise<EventPage> {
    return await ctx.runQuery(
      this.component.queries.list as never,
      {
        name,
        paginationOpts,
        scope: opts.scope ?? this.scope,
      } as never,
    );
  }

  /** One session by `sessionRef`, or `null` when none is stored (never tracked, or pruned). */
  async session(
    ctx: QueryCtx,
    sessionRef: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { scope?: string } = {},
  ): Promise<null | SessionView> {
    return await ctx.runQuery(
      this.component.queries.session as never,
      {
        scope: opts.scope ?? this.scope,
        sessionRef,
      } as never,
    );
  }

  // eslint-disable-next-line write-good-comments/write-good-comments -- published TSDoc in the .d.ts; rewording it changes the declarations
  /**
   * One page of sessions, newest `startTs` first: all of the scope's, or one `subjectRef`'s, with
   * `startTs` inside the optional inclusive `range`; `numItems` is clamped to 1000.
   */
  async sessions(
    ctx: QueryCtx,
    paginationOpts: PaginationOpts,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: { range?: Range; scope?: string; subjectRef?: string } = {},
  ): Promise<SessionPage> {
    return await ctx.runQuery(
      this.component.queries.sessions as never,
      {
        paginationOpts,
        range: opts.range,
        scope: opts.scope ?? this.scope,
        subjectRef: opts.subjectRef,
      } as never,
    );
  }

  /**
   * Store `retentionDays` and `sessionIdleMs` for the scope so the prune and close-sessions crons
   * use them. Omitted options fall back to the constructor config. The `sampleRate` option is
   * deprecated (see below): `track` uses the client's `sampleRate`.
   */
  async configure(
    ctx: MutationCtx,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: {
      retentionDays?: number;
      /**
       * @deprecated Stored but ignored; will be removed or applied in a future major. `track`
       * samples with the `sampleRate` passed to the `AnalyticsClient` constructor.
       */
      sampleRate?: number;
      scope?: string;
      sessionIdleMs?: number;
    } = {},
  ): Promise<void> {
    await ctx.runMutation(
      this.component.mutations.configure as never,
      {
        retentionDays: opts.retentionDays ?? this.config.retentionDays,
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- configure forwards its own published, deprecated option until a major removes it
        sampleRate: opts.sampleRate ?? this.config.sampleRate,
        scope: opts.scope ?? this.scope,
        sessionIdleMs: opts.sessionIdleMs ?? this.config.sessionIdleMs,
      } as never,
    );
  }
}
