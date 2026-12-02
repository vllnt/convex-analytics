/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    mutations: {
      configSet: FunctionReference<
        "mutation",
        "internal",
        { key: string; scope: string; value: string },
        null,
        Name
      >;
      configure: FunctionReference<
        "mutation",
        "internal",
        {
          retentionDays?: number;
          sampleRate?: number;
          scope: string;
          sessionIdleMs?: number;
        },
        null,
        Name
      >;
      track: FunctionReference<
        "mutation",
        "internal",
        {
          dedupeKey?: string;
          dimensions: Array<string>;
          granularities: Array<"minute" | "hour" | "day">;
          name: string;
          props?: Record<string, string | number | boolean | null>;
          sampleRate?: number;
          scope: string;
          sessionRef?: string;
          subjectRef?: string;
          ts?: number;
        },
        "tracked" | "dropped" | "duplicate",
        Name
      >;
    };
    queries: {
      configGet: FunctionReference<
        "query",
        "internal",
        { key: string; scope: string },
        string | null,
        Name
      >;
      distribution: FunctionReference<
        "query",
        "internal",
        {
          buckets: Array<number>;
          measure: string;
          name: string;
          range?: { from?: number; to?: number };
          scope: string;
          where?: { dim: string; val: string | number | boolean | null };
        },
        {
          bins: Array<{ count: number; upper: number }>;
          count: number;
          overflow: number;
          sum: number;
          truncated: boolean;
        },
        Name
      >;
      funnel: FunctionReference<
        "query",
        "internal",
        {
          range: { from?: number; to?: number };
          scope: string;
          steps: Array<string>;
        },
        {
          steps: Array<{ count: number; name: string; rate: number }>;
          truncated: boolean;
        },
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        {
          name: string;
          paginationOpts: { cursor: string | null; numItems: number };
          scope: string;
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            _creationTime: number;
            _id: string;
            dedupeKey?: string;
            name: string;
            props: Record<string, string | number | boolean | null>;
            scope: string;
            seq: number;
            sessionRef?: string;
            subjectRef?: string;
            ts: number;
          }>;
        },
        Name
      >;
      metric: FunctionReference<
        "query",
        "internal",
        {
          name: string;
          range?: { from?: number; to?: number };
          scope: string;
          where?: { dim: string; val: string | number | boolean | null };
        },
        { count: number; truncated: boolean },
        Name
      >;
      retention: FunctionReference<
        "query",
        "internal",
        {
          cohortRange: { from?: number; to?: number };
          granularity?: "minute" | "hour" | "day";
          periods: number;
          scope: string;
        },
        {
          cohorts: Array<{
            cohort: number;
            retained: Array<number>;
            size: number;
          }>;
          truncated: boolean;
        },
        Name
      >;
      session: FunctionReference<
        "query",
        "internal",
        { scope: string; sessionRef: string },
        {
          endTs?: number;
          eventCount: number;
          lastTs: number;
          scope: string;
          sessionRef: string;
          startTs: number;
          subjectRef?: string;
        } | null,
        Name
      >;
      sessions: FunctionReference<
        "query",
        "internal",
        {
          paginationOpts: { cursor: string | null; numItems: number };
          range?: { from?: number; to?: number };
          scope: string;
          subjectRef?: string;
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            endTs?: number;
            eventCount: number;
            lastTs: number;
            scope: string;
            sessionRef: string;
            startTs: number;
            subjectRef?: string;
          }>;
        },
        Name
      >;
      timeseries: FunctionReference<
        "query",
        "internal",
        {
          granularity: "minute" | "hour" | "day";
          name: string;
          range: { from?: number; to?: number };
          scope: string;
          where?: { dim: string; val: string | number | boolean | null };
        },
        {
          points: Array<{ bucket: number; count: number }>;
          truncated: boolean;
        },
        Name
      >;
      top: FunctionReference<
        "query",
        "internal",
        {
          dimension: string;
          limit?: number;
          name: string;
          range?: { from?: number; to?: number };
          scope: string;
        },
        { rows: Array<{ count: number; value: string }>; truncated: boolean },
        Name
      >;
      uniques: FunctionReference<
        "query",
        "internal",
        {
          granularity: "minute" | "hour" | "day";
          range: { from?: number; to?: number };
          scope: string;
        },
        {
          dau: number;
          mau: number;
          trend: Array<{ bucket: number; uniques: number }>;
          truncated: boolean;
          wau: number;
        },
        Name
      >;
    };
  };
