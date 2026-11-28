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
    expect((await read()).truncated).toBe(true);
  }, 300000);
});
