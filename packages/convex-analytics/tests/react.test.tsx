import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";

/**
 * Controlled `convex/react`: `useQuery` records its (ref, ...args) and returns a
 * scripted value, so each hook's arg-passing + reactive return is asserted
 * without a live Convex backend (that is the consuming app's E2E).
 */
const calls: Array<{ ref: unknown; args: unknown[] }> = [];
let nextReturn: unknown;

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, ...args: unknown[]) => {
    calls.push({ ref, args });
    return nextReturn;
  },
}));

import { makeFunctionReference } from "convex/server";
import {
  useMetric,
  useTop,
  useTimeseries,
  useUniques,
  type MetricArgs,
  type TopArgs,
  type TimeseriesArgs,
  type UniquesArgs,
  type MetricResult,
  type TopResult,
  type TimeseriesResult,
  type UniquesView,
} from "../src/react/index.js";

/**
 * Convex codegen types a host query's args as an object type, not an interface; the mapped
 * type gives the documented `*Args` interfaces that shape so they satisfy `DefaultFunctionArgs`.
 */
type HostArgs<T> = { [K in keyof T]: T[K] };

const metricRef = makeFunctionReference<"query", HostArgs<MetricArgs>, MetricResult>(
  "analytics:metric",
);
const topRef = makeFunctionReference<"query", HostArgs<TopArgs>, TopResult>("analytics:top");
const timeseriesRef = makeFunctionReference<"query", HostArgs<TimeseriesArgs>, TimeseriesResult>(
  "analytics:timeseries",
);
const uniquesRef = makeFunctionReference<"query", HostArgs<UniquesArgs>, UniquesView>(
  "analytics:uniques",
);

beforeEach(() => {
  calls.length = 0;
  nextReturn = undefined;
});

describe("react hooks — arg passing + reactive return", () => {
  it("useMetric forwards ref + args and returns the query value", () => {
    nextReturn = { count: 42, truncated: false };
    const { result } = renderHook(() =>
      useMetric(metricRef, { name: "signup", range: { from: 1, to: 2 } }),
    );
    expect(result.current).toEqual({ count: 42, truncated: false });
    expect(calls).toEqual([
      { ref: metricRef, args: [{ name: "signup", range: { from: 1, to: 2 } }] },
    ]);
  });

  it("useMetric returns undefined while loading", () => {
    const { result } = renderHook(() => useMetric(metricRef, { name: "x" }));
    expect(result.current).toBeUndefined();
  });

  it("useTop forwards ref + args and returns rows", () => {
    nextReturn = { rows: [{ value: "pro", count: 3 }], truncated: true };
    const { result } = renderHook(() =>
      useTop(topRef, { name: "signup", dimension: "plan" }),
    );
    expect(result.current).toEqual({ rows: [{ value: "pro", count: 3 }], truncated: true });
    expect(calls[0]).toEqual({
      ref: topRef,
      args: [{ name: "signup", dimension: "plan" }],
    });
  });

  it("useTimeseries forwards ref + args and returns points", () => {
    nextReturn = { points: [{ bucket: 0, count: 5 }], truncated: true };
    const { result } = renderHook(() =>
      useTimeseries(timeseriesRef, {
        name: "visit",
        granularity: "day",
        range: {},
      }),
    );
    expect(result.current).toEqual({ points: [{ bucket: 0, count: 5 }], truncated: true });
    expect(calls[0]!.ref).toBe(timeseriesRef);
  });

  it("useUniques forwards ref + args and returns the view", () => {
    nextReturn = { dau: 1, wau: 1, mau: 1, trend: [], truncated: true };
    const { result } = renderHook(() =>
      useUniques(uniquesRef, { range: {}, granularity: "day" }),
    );
    expect(result.current).toEqual({ dau: 1, wau: 1, mau: 1, trend: [], truncated: true });
    expect(calls[0]!.ref).toBe(uniquesRef);
  });

  it("passes 'skip' through to defer a query", () => {
    renderHook(() => useMetric(metricRef, "skip"));
    expect(calls[0]!.args).toEqual(["skip"]);
  });

  it("useTop, useTimeseries and useUniques return undefined while loading", () => {
    expect(renderHook(() => useTop(topRef, { name: "x", dimension: "d" })).result.current)
      .toBeUndefined();
    expect(
      renderHook(() => useTimeseries(timeseriesRef, { name: "x", granularity: "day", range: {} }))
        .result.current,
    ).toBeUndefined();
    expect(
      renderHook(() => useUniques(uniquesRef, { range: {}, granularity: "day" })).result.current,
    ).toBeUndefined();
  });

  it("useTop, useTimeseries and useUniques pass 'skip' through", () => {
    renderHook(() => useTop(topRef, "skip"));
    renderHook(() => useTimeseries(timeseriesRef, "skip"));
    renderHook(() => useUniques(uniquesRef, "skip"));
    expect(calls).toEqual([
      { ref: topRef, args: ["skip"] },
      { ref: timeseriesRef, args: ["skip"] },
      { ref: uniquesRef, args: ["skip"] },
    ]);
  });
});
