import { describe, expect, it } from "vitest";

import { bucketSize, bucketStart, tupleKey, valueKey } from "../src/shared.js";

describe("shared helpers", () => {
  it("bucketStart truncates to minute, hour and day boundaries", () => {
    const ts = Date.UTC(2026, 0, 15, 10, 37, 12);
    expect(bucketStart(ts, "minute")).toBe(Date.UTC(2026, 0, 15, 10, 37, 0));
    expect(bucketStart(ts, "hour")).toBe(Date.UTC(2026, 0, 15, 10, 0, 0));
    expect(bucketStart(ts, "day")).toBe(Date.UTC(2026, 0, 15, 0, 0, 0));
  });

  it("bucketSize returns minute/hour/day millis", () => {
    expect(bucketSize("minute")).toBe(60_000);
    expect(bucketSize("hour")).toBe(3_600_000);
    expect(bucketSize("day")).toBe(86_400_000);
  });

  it("tupleKey keeps delimiter-bearing scope/name pairs distinct", () => {
    expect(tupleKey("a:b", "c")).not.toBe(tupleKey("a", "b:c"));
  });

  it("valueKey stringifies scalars and maps null to 'null'", () => {
    expect(valueKey("x")).toBe("x");
    expect(valueKey(42)).toBe("42");
    expect(valueKey(true)).toBe("true");
    expect(valueKey(false)).toBe("false");
    // eslint-disable-next-line unicorn/no-null -- null is a Scalar; this test feeds it to valueKey
    expect(valueKey(null)).toBe("null");
  });
});
