/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { convexTest } from "convex-test";
import { componentsGeneric, defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../src/component/_generated/component.js";
import analyticsTest, { register } from "../src/test.js";

/** A host app schema with a table of its own, next to the mounted component. */
const hostSchema = defineSchema({ notes: defineTable({ text: v.string() }) });
/** No host functions are needed: the tests call the component's functions directly. */
const hostModules = { "./_generated/api.js": () => Promise.resolve({}) };
/**
 * `components` as a host's codegen types it for two mounts, `analytics` and `second`; Convex's
 * generated `api.ts` builds it with the same `componentsGeneric()` cast.
 */
const components = componentsGeneric() as unknown as {
  analytics: ComponentApi<"analytics">;
  second: ComponentApi<"second">;
};

describe("./test register", () => {
  it("registers the component and its children under the default name", async () => {
    const t = convexTest(hostSchema, hostModules);
    register(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("notes", { text: "host data" });
    });
    // track calls the nested rateLimiter and shardedCounter children.
    expect(
      await t.mutation(components.analytics.mutations.track, {
        scope: "s", name: "e", sessionRef: "x", dimensions: [], granularities: [],
      }),
    ).toBe("tracked");
    expect((await t.query(components.analytics.queries.metric, { scope: "s", name: "e" })).count).toBe(1);
    const notes = await t.run(async (ctx) => ctx.db.query("notes").collect());
    expect(notes.map((n) => n.text)).toEqual(["host data"]);
  });

  it("keeps two mounts with different names apart (the default export works the same)", async () => {
    const t = convexTest(hostSchema, hostModules);
    analyticsTest.register(t);
    analyticsTest.register(t, "second");
    await t.mutation(components.second.mutations.track, {
      scope: "s", name: "e", dimensions: [], granularities: [],
    });
    expect((await t.query(components.second.queries.metric, { scope: "s", name: "e" })).count).toBe(1);
    expect((await t.query(components.analytics.queries.metric, { scope: "s", name: "e" })).count).toBe(0);
    expect(Object.keys(analyticsTest.schema.tables).sort()).toEqual(
      ["config", "events", "rollups", "scopes", "sessions", "subjects"],
    );
    expect(Object.keys(analyticsTest.modules).length).toBeGreaterThan(0);
  });
});
