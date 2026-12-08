/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";
import schema from "../src/component/schema.js";

import { defined, initConvexTest } from "./test-helpers.js";

const DAY = Date.UTC(2026, 0, 15, 10, 0, 0);

type Exported = {
  tables: {
    indexes: { fields: string[]; indexDescriptor: string }[];
    tableName: string;
  }[];
};

function indexesOf(table: string): string[] {
  const exported = JSON.parse(
    (schema as unknown as { export(): string }).export(),
  ) as Exported;
  return defined(exported.tables.find((t) => t.tableName === table))
    .indexes.map((index) => index.indexDescriptor)
    .sort();
}

describe("write path cost", () => {
  it("keeps only the indexes a query reads", () => {
    expect(indexesOf("events")).toEqual([
      "by_dedupe",
      "by_scope_name_ts",
      "by_scope_ts",
    ]);
    expect(indexesOf("sessions")).toEqual([
      "by_scope_endTs_lastTs",
      "by_scope_session",
      "by_scope_startTs",
      "by_scope_subject_startTs",
    ]);
    expect(indexesOf("rollups")).toEqual([
      "by_scope_name_gran_bucket_dim",
      "by_scope_name_gran_dim_val_bucket",
    ]);
  });

  it("metric and timeseries read one series among many dimension values", async () => {
    const t = initConvexTest();
    for (const plan of ["free", "pro", "pro", "team"]) {
      await t.mutation(api.mutations.track, {
        dimensions: ["plan", "region"],
        granularities: ["day"],
        name: "e",
        props: { plan, region: "eu" },
        scope: "s",
        ts: DAY,
      });
    }
    const range = { from: DAY - 86_400_000, to: DAY + 86_400_000 };
    const metric = await t.query(api.queries.metric, {
      name: "e",
      range,
      scope: "s",
      where: { dim: "plan", val: "pro" },
    });
    expect(metric.count).toBe(2);
    const metric2 = await t.query(api.queries.metric, {
      name: "e",
      range,
      scope: "s",
    });
    expect(metric2.count).toBe(4);
    const timeseries = await t.query(api.queries.timeseries, {
      granularity: "day",
      name: "e",
      range,
      scope: "s",
      where: { dim: "region", val: "eu" },
    });
    expect(timeseries.points).toEqual([
      { bucket: Date.UTC(2026, 0, 15), count: 4 },
    ]);
  });
});
