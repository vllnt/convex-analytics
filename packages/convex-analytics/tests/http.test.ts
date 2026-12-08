/// <reference types="vite/client" />
import { beforeEach, describe, expect, it } from "vitest";

import { api } from "../src/component/_generated/api.js";

import { FIRST_CURSOR, initConvexTest } from "./test-helpers.js";

const KEY = "secret-key";
const D = (day: number) => Date.UTC(2026, 0, day, 10, 0, 0);

async function withKey(
  t: ReturnType<typeof initConvexTest>,
  scope = "default",
): Promise<void> {
  await t.mutation(api.mutations.configSet, {
    key: "apiKeys",
    scope,
    value: JSON.stringify([KEY]),
  });
}

const auth = { "x-api-key": KEY } as Record<string, string>;

describe("http auth", () => {
  let t: ReturnType<typeof initConvexTest>;
  beforeEach(async () => {
    t = initConvexTest();
    await withKey(t);
  });

  it("401s with no x-api-key header", async () => {
    const response = await t.fetch("/metric?name=e", { method: "GET" });
    expect(response.status).toBe(401);
  });

  it("401s when apiKeys is unconfigured for the scope", async () => {
    const response = await t.fetch("/metric?name=e&scope=other", {
      headers: auth,
      method: "GET",
    });
    expect(response.status).toBe(401);
  });

  it("401s with a wrong key", async () => {
    const response = await t.fetch("/metric?name=e", {
      headers: { "x-api-key": "nope" },
      method: "GET",
    });
    expect(response.status).toBe(401);
  });

  it("401s on /track, /top, /timeseries without a key", async () => {
    const response = await t.fetch("/track", { body: "{}", method: "POST" });
    expect(response.status).toBe(401);
    const response2 = await t.fetch("/top?name=e&dimension=d", {
      method: "GET",
    });
    expect(response2.status).toBe(401);
    const response3 = await t.fetch("/timeseries?name=e", { method: "GET" });
    expect(response3.status).toBe(401);
  });
});

describe("POST /track", () => {
  let t: ReturnType<typeof initConvexTest>;
  beforeEach(async () => {
    t = initConvexTest();
    await withKey(t);
  });

  it("tracks an event and returns 201", async () => {
    const response = await t.fetch("/track", {
      body: JSON.stringify({
        dedupeKey: "k1",
        dimensions: ["plan"],
        granularities: ["day"],
        name: "signup",
        props: { plan: "pro" },
        sampleRate: 1,
        sessionRef: "s1",
        subjectRef: "u1",
        ts: D(1),
      }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ result: "tracked" });
    const metric = await t.query(api.queries.metric, {
      name: "signup",
      scope: "default",
    });
    expect(metric.count).toBe(1);
  });

  it("defaults granularities to [day] when omitted", async () => {
    const response = await t.fetch("/track", {
      body: JSON.stringify({ dimensions: [], name: "e" }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(201);
  });

  it("400s on invalid JSON", async () => {
    const response = await t.fetch("/track", {
      body: "{not json",
      headers: auth,
      method: "POST",
    });
    expect(response.status).toBe(400);
  });

  it("400s when name is missing", async () => {
    const response = await t.fetch("/track", {
      body: JSON.stringify({ dimensions: [] }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(400);
  });

  it("400s when dimensions is missing", async () => {
    const response = await t.fetch("/track", {
      body: JSON.stringify({ name: "e" }),
      headers: { ...auth, "Content-Type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(400);
  });
});

describe("GET query endpoints", () => {
  let t: ReturnType<typeof initConvexTest>;
  beforeEach(async () => {
    t = initConvexTest();
    await withKey(t);
    await t.mutation(api.mutations.track, {
      dimensions: ["plan"],
      granularities: ["hour", "day"],
      name: "view",
      props: { plan: "pro" },
      scope: "default",
      subjectRef: "u1",
      ts: D(1),
    });
  });

  it("/metric returns the total, and a where-filtered count", async () => {
    const response = await t.fetch("/metric?name=view", { headers: auth });
    const body = await response.json();
    expect(body.count).toBe(1);
    const filtered = await t.fetch("/metric?name=view&dim=plan&val=pro", {
      headers: auth,
    });
    const body2 = await filtered.json();
    expect(body2.count).toBe(1);
  });

  it("/metric 400s without name", async () => {
    const response = await t.fetch("/metric", { headers: auth });
    expect(response.status).toBe(400);
  });

  it("/top returns a breakdown (with and without limit), 400 without dimension or name", async () => {
    const response3 = await t.fetch("/top?name=view&dimension=plan&limit=5", {
      headers: auth,
    });
    expect(await response3.json()).toEqual({
      rows: [{ count: 1, value: "pro" }],
      truncated: false,
    });
    const noLimit = await t.fetch("/top?name=view&dimension=plan", {
      headers: auth,
    });
    expect(await noLimit.json()).toEqual({
      rows: [{ count: 1, value: "pro" }],
      truncated: false,
    });
    const response = await t.fetch("/top?name=view", { headers: auth });
    expect(response.status).toBe(400);
    const response2 = await t.fetch("/top?dimension=plan", { headers: auth });
    expect(response2.status).toBe(400);
  });

  it("/timeseries returns buckets, 400 on bad granularity or missing name", async () => {
    const response4 = await t.fetch(
      `/timeseries?name=view&granularity=day&from=${D(1)}`,
      { headers: auth },
    );
    const body = await response4.json();
    expect(body.points[0].count).toBe(1);
    expect(body.truncated).toBe(false);
    const response = await t.fetch("/timeseries?name=view&granularity=minute", {
      headers: auth,
    });
    expect(response.status).toBe(200);
    const response2 = await t.fetch("/timeseries?name=view&granularity=year", {
      headers: auth,
    });
    expect(response2.status).toBe(400);
    const response3 = await t.fetch("/timeseries?granularity=day", {
      headers: auth,
    });
    expect(response3.status).toBe(400);
  });

  it("/uniques returns DAU/WAU/MAU, 400 on bad granularity", async () => {
    const response3 = await t.fetch(
      `/uniques?granularity=day&from=${D(1)}&to=${D(2)}`,
      { headers: auth },
    );
    const body = await response3.json();
    expect(body.mau).toBe(1);
    expect(body.truncated).toBe(false);
    const response = await t.fetch("/uniques?granularity=minute", {
      headers: auth,
    });
    expect(response.status).toBe(200);
    const response2 = await t.fetch("/uniques?granularity=year", {
      headers: auth,
    });
    expect(response2.status).toBe(400);
  });

  it("/timeseries and /uniques default the range to {} when no from/to given", async () => {
    const ts = await t.fetch("/timeseries?name=view&granularity=day", {
      headers: auth,
    });
    expect(ts.status).toBe(200);
    const u = await t.fetch("/uniques?granularity=day", { headers: auth });
    expect(u.status).toBe(200);
  });

  it("/timeseries and /uniques default granularity to day when the param is absent", async () => {
    const ts = await t.fetch("/timeseries?name=view", { headers: auth });
    expect(ts.status).toBe(200);
    const u = await t.fetch("/uniques", { headers: auth });
    expect(u.status).toBe(200);
  });

  it("/metric accepts a to-only range (from absent)", async () => {
    const response = await t.fetch(`/metric?name=view&to=${D(5)}`, {
      headers: auth,
    });
    expect(response.status).toBe(200);
  });

  it("/uniques 401s without a key", async () => {
    const response = await t.fetch("/uniques?granularity=day", {
      method: "GET",
    });
    expect(response.status).toBe(401);
  });

  it("/metric ignores a half-specified where (dim without val)", async () => {
    const response = await t.fetch("/metric?name=view&dim=plan", {
      headers: auth,
    });
    const body = await response.json();
    expect(body.count).toBe(1);
  });
});

describe("REST results, scope fallback and keys", () => {
  let t: ReturnType<typeof initConvexTest>;
  const post = (body: unknown, headers: Record<string, string> = auth) =>
    t.fetch("/track", {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { ...headers, "Content-Type": "application/json" },
      method: "POST",
    });
  beforeEach(async () => {
    t = initConvexTest();
    await withKey(t);
  });

  it("answers 201 with result dropped (sampled out) and duplicate (dedupeKey seen)", async () => {
    const dropped = await post({ dimensions: [], name: "e", sampleRate: 0 });
    expect(dropped.status).toBe(201);
    expect(await dropped.json()).toEqual({ result: "dropped" });

    const post2 = await post({ dedupeKey: "k", dimensions: [], name: "e" });
    expect(await post2.json()).toEqual({ result: "tracked" });
    const duplicate = await post({ dedupeKey: "k", dimensions: [], name: "e" });
    expect(duplicate.status).toBe(201);
    expect(await duplicate.json()).toEqual({ result: "duplicate" });
    const metric = await t.query(api.queries.metric, {
      name: "e",
      scope: "default",
    });
    expect(metric.count).toBe(1);
  });

  it("falls back to the default scope for an empty or non-string scope", async () => {
    const post2 = await post({ dimensions: [], name: "e", scope: "" });
    expect(post2.status).toBe(201);
    const post3 = await post({ dimensions: [], name: "e", scope: 7 });
    expect(post3.status).toBe(201);
    const metric = await t.query(api.queries.metric, {
      name: "e",
      scope: "default",
    });
    expect(metric.count).toBe(2);
    const response = await t.fetch("/metric?name=e&scope=", { headers: auth });
    expect(await response.json()).toEqual({
      count: 2,
      name: "e",
      truncated: false,
    });
  });

  it("accepts any key of a multi-key apiKeys list", async () => {
    await t.mutation(api.mutations.configSet, {
      key: "apiKeys",
      scope: "default",
      value: JSON.stringify(["first", "second"]),
    });
    const response = await t.fetch("/metric?name=e", {
      headers: { "x-api-key": "second" },
    });
    expect(response.status).toBe(200);
    const response2 = await t.fetch("/metric?name=e", {
      headers: { "x-api-key": "third" },
    });
    expect(response2.status).toBe(401);
  });

  it("names each auth failure in the 401 body, including a stored empty key list", async () => {
    const body = async (
      headers: Record<string, string>,
      scope = "default",
    ): Promise<unknown> => {
      const response = await t.fetch(`/metric?name=e&scope=${scope}`, {
        headers,
      });
      return response.json();
    };
    expect(await body({})).toEqual({ error: "Missing x-api-key header" });
    expect(await body({ "x-api-key": "nope" })).toEqual({
      error: "Invalid API key",
    });
    expect(await body(auth, "unset")).toEqual({
      error: "API keys not configured",
    });
    await t.mutation(api.mutations.configSet, {
      key: "apiKeys",
      scope: "blank",
      value: "",
    });
    expect(await body(auth, "blank")).toEqual({
      error: "API keys not configured",
    });
  });

  it("rejects invalid JSON with 400 before checking the key", async () => {
    const response = await post("{not json", {});
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid JSON body" });
  });

  it("ignores wrong-typed optional fields and tracks with server time", async () => {
    const before = Date.now();
    const response = await post({
      dedupeKey: {},
      dimensions: [],
      name: "e",
      sessionRef: false,
      subjectRef: 1,
      ts: "x",
    });
    expect(await response.json()).toEqual({ result: "tracked" });
    const page = await t.query(api.queries.list, {
      name: "e",
      paginationOpts: { cursor: FIRST_CURSOR, numItems: 1 },
      scope: "default",
    });
    expect(page.page[0]?.ts).toBeGreaterThanOrEqual(before);
    expect(page.page[0]?.subjectRef).toBeUndefined();
  });
});
