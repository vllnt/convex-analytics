/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { api } from "../src/component/_generated/api.js";
import { initConvexTest, insertEvents } from "./test-helpers.js";

const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

describe("documented read cap: funnel on a later step", () => {
  it("flags truncated when only a later step passes 10,000 events", async () => {
    const t = initConvexTest();
    await insertEvents(t, "a", 1, D(1), () => ({ subjectRef: "u0" }));
    await insertEvents(t, "b", 10000, D(2), (i) => ({ subjectRef: `u${i}` }));
    const range = { from: D(1), to: D(3) };
    const read = () => t.query(api.queries.funnel, { scope: "s", steps: ["a", "b"], range });
    expect(await read()).toEqual({
      steps: [
        { name: "a", count: 1, rate: 1 },
        { name: "b", count: 1, rate: 1 },
      ],
      truncated: false,
    });
    await insertEvents(t, "b", 1, D(2) + 10000, () => ({ subjectRef: "u10000" }));
    expect((await t.query(api.queries.funnel, { scope: "s", steps: ["a", "b"], range })).truncated)
      .toBe(true);
  }, 300000);
});

describe("documented read cap: funnel total", () => {
  // Convex's per-function limits are on, so a cap above them fails here as it would in production.
  it("a 4-step funnel shares 30,000 reads between its steps and flags truncated", async () => {
    const t = initConvexTest({ transactionLimits: true });
    for (const step of ["a", "b", "c", "d"]) {
      await insertEvents(t, step, 7500, D(1), (i) => ({ subjectRef: `u${i}` }));
    }
    const range = { from: D(1) - 1, to: D(2) };
    const read = () => t.query(api.queries.funnel, { scope: "s", steps: ["a", "b", "c", "d"], range });
    // 7,500 events per step is one past the 7,499-event share of each of 4 steps.
    const cut = await read();
    expect(cut.truncated).toBe(true);
    expect(cut.steps.map((s) => s.count)).toEqual([7499, 7499, 7499, 7499]);
  }, 300000);

  it("a repeated step name is read once, so it does not take a share of the budget", async () => {
    const t = initConvexTest({ transactionLimits: true });
    await insertEvents(t, "a", 10000, D(1), (i) => ({ subjectRef: `u${i}` }));
    await insertEvents(t, "b", 10000, D(1) + 10000, (i) => ({ subjectRef: `u${i}` }));
    const range = { from: D(1) - 1, to: D(2) };
    // Two distinct names: each keeps the full 10,000-event per-step cap.
    expect(
      await t.query(api.queries.funnel, { scope: "s", steps: ["a", "b", "a", "b"], range }),
    ).toEqual({
      steps: [
        { name: "a", count: 10000, rate: 1 },
        { name: "b", count: 10000, rate: 1 },
        { name: "a", count: 0, rate: 0 },
        { name: "b", count: 0, rate: 0 },
      ],
      truncated: false,
    });
  }, 300000);
});
