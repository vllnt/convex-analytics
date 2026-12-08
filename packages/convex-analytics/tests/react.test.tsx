import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Controlled `convex/react`: `useQuery` records its (ref, ...args) and returns a
 * scripted value, so each hook's arg-passing + reactive return is asserted
 * without a live Convex backend (that is the consuming app's E2E).
 */
const calls: { args: unknown[]; ref: unknown }[] = [];
let nextReturn: unknown;

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, ...arguments_: unknown[]) => {
    calls.push({ args: arguments_, ref });
    return nextReturn;
  },
}));

import { makeFunctionReference } from "convex/server";

import {
  type MetricArgs as MetricArguments,
  type MetricResult,
  type TimeseriesArgs as TimeseriesArguments,
  type TimeseriesResult,
  type TopArgs as TopArguments,
  type TopResult,
  type UniquesArgs as UniquesArguments,
  type UniquesView,
  useMetric,
  useTimeseries,
  useTop,
  useUniques,
} from "../src/react/index.js";

/**
 * Convex codegen types a host query's args as an object type, not an interface; the mapped
 * type gives the documented `*Args` interfaces that shape so they fit `DefaultFunctionArgs`.
 */
type HostArguments<T> = { [K in keyof T]: T[K] };

const metricRef = makeFunctionReference<
  "query",
  HostArguments<MetricArguments>,
  MetricResult
>("analytics:metric");
const topRef = makeFunctionReference<
  "query",
  HostArguments<TopArguments>,
  TopResult
>("analytics:top");
const timeseriesRef = makeFunctionReference<
  "query",
  HostArguments<TimeseriesArguments>,
  TimeseriesResult
>("analytics:timeseries");
const uniquesRef = makeFunctionReference<
  "query",
  HostArguments<UniquesArguments>,
  UniquesView
>("analytics:uniques");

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
      { args: [{ name: "signup", range: { from: 1, to: 2 } }], ref: metricRef },
    ]);
  });

  it("useMetric returns undefined while loading", () => {
    const { result } = renderHook(() => useMetric(metricRef, { name: "x" }));
    expect(result.current).toBeUndefined();
  });

  it("useTop forwards ref + args and returns rows", () => {
    nextReturn = { rows: [{ count: 3, value: "pro" }], truncated: true };
    const { result } = renderHook(() =>
      useTop(topRef, { dimension: "plan", name: "signup" }),
    );
    expect(result.current).toEqual({
      rows: [{ count: 3, value: "pro" }],
      truncated: true,
    });
    expect(calls[0]).toEqual({
      args: [{ dimension: "plan", name: "signup" }],
      ref: topRef,
    });
  });

  it("useTimeseries forwards ref + args and returns points", () => {
    nextReturn = { points: [{ bucket: 0, count: 5 }], truncated: true };
    const { result } = renderHook(() =>
      useTimeseries(timeseriesRef, {
        granularity: "day",
        name: "visit",
        range: {},
      }),
    );
    expect(result.current).toEqual({
      points: [{ bucket: 0, count: 5 }],
      truncated: true,
    });
    expect(calls[0]?.ref).toBe(timeseriesRef);
  });

  it("useUniques forwards ref + args and returns the view", () => {
    nextReturn = { dau: 1, mau: 1, trend: [], truncated: true, wau: 1 };
    const { result } = renderHook(() =>
      useUniques(uniquesRef, { granularity: "day", range: {} }),
    );
    expect(result.current).toEqual({
      dau: 1,
      mau: 1,
      trend: [],
      truncated: true,
      wau: 1,
    });
    expect(calls[0]?.ref).toBe(uniquesRef);
  });

  it("passes 'skip' through to defer a query", () => {
    renderHook(() => useMetric(metricRef, "skip"));
    expect(calls[0]?.args).toEqual(["skip"]);
  });

  it("useTop, useTimeseries and useUniques return undefined while loading", () => {
    expect(
      renderHook(() => useTop(topRef, { dimension: "d", name: "x" })).result
        .current,
    ).toBeUndefined();
    expect(
      renderHook(() =>
        useTimeseries(timeseriesRef, {
          granularity: "day",
          name: "x",
          range: {},
        }),
      ).result.current,
    ).toBeUndefined();
    expect(
      renderHook(() =>
        useUniques(uniquesRef, { granularity: "day", range: {} }),
      ).result.current,
    ).toBeUndefined();
  });

  it("useTop, useTimeseries and useUniques pass 'skip' through", () => {
    renderHook(() => useTop(topRef, "skip"));
    renderHook(() => useTimeseries(timeseriesRef, "skip"));
    renderHook(() => useUniques(uniquesRef, "skip"));
    expect(calls).toEqual([
      { args: ["skip"], ref: topRef },
      { args: ["skip"], ref: timeseriesRef },
      { args: ["skip"], ref: uniquesRef },
    ]);
  });
});
