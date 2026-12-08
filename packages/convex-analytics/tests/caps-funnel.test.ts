/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("documented read cap: funnel on a later step", () => {
  it("flags truncated when only a later step passes 10,000 events", async () => {
    const t = initConvexTest();
    await insertEvents(t, { count: 1, name: "a", start: D(1) }, () => ({
      subjectRef: "u0",
    }));
    await insertEvents(
      t,
      { count: 10_000, name: "b", start: D(2) },
      (index) => ({
        subjectRef: `u${index}`,
      }),
    );
    const range = { from: D(1), to: D(3) };
    const read = () =>
      t.query(api.queries.funnel, { range, scope: "s", steps: ["a", "b"] });
    expect(await read()).toEqual({
      steps: [
        { count: 1, name: "a", rate: 1 },
        { count: 1, name: "b", rate: 1 },
      ],
      truncated: false,
    });
    await insertEvents(
      t,
      { count: 1, name: "b", start: D(2) + 10_000 },
      () => ({
        subjectRef: "u10000",
      }),
    );
    const funnel = await t.query(api.queries.funnel, {
      range,
      scope: "s",
      steps: ["a", "b"],
    });
    expect(funnel.truncated).toBe(true);
  }, 300_000);
});

describe("documented read cap: funnel total", () => {
  // Convex's per-function limits are on, so a cap above them fails here as it would in production.
  it("a 4-step funnel shares 30,000 reads between its steps and flags truncated", async () => {
    const t = initConvexTest({ transactionLimits: true });
    for (const step of ["a", "b", "c", "d"]) {
      await insertEvents(
        t,
        { count: 7500, name: step, start: D(1) },
        (index) => ({
          subjectRef: `u${index}`,
        }),
      );
    }
    const range = { from: D(1) - 1, to: D(2) };
    const read = () =>
      t.query(api.queries.funnel, {
        range,
        scope: "s",
        steps: ["a", "b", "c", "d"],
      });
    // 7,500 events per step is one past the 7,499-event share of each of 4 steps.
    const cut = await read();
    expect(cut.truncated).toBe(true);
    expect(cut.steps.map((s) => s.count)).toEqual([7499, 7499, 7499, 7499]);
  }, 300_000);

  it("a repeated step name is read once, so it does not take a share of the budget", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(
      t,
      { count: 10_000, name: "a", start: D(1) },
      (index) => ({
        subjectRef: `u${index}`,
      }),
    );
    await insertEvents(
      t,
      { count: 10_000, name: "b", start: D(1) + 10_000 },
      (index) => ({
        subjectRef: `u${index}`,
      }),
    );
    const range = { from: D(1) - 1, to: D(2) };
    // Two distinct names: each keeps the full 10,000-event per-step cap.
    expect(
      await t.query(api.queries.funnel, {
        range,
        scope: "s",
        steps: ["a", "b", "a", "b"],
      }),
    ).toEqual({
      steps: [
        { count: 10_000, name: "a", rate: 1 },
        { count: 10_000, name: "b", rate: 1 },
        { count: 0, name: "a", rate: 0 },
        { count: 0, name: "b", rate: 0 },
      ],
      truncated: false,
    });
  }, 300_000);
});
