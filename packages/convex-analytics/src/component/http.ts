import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";

import { api } from "./_generated/api.js";
import type { ActionCtx } from "./_generated/server.js";
import { httpAction } from "./_generated/server.js";
import { assertProps } from "./validators.js";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    headers: { "Content-Type": "application/json" },
    status,
  });
}

function error(message: string, status = 400): Response {
  return json({ error: message }, status);
}

/**
 * Run a handler body and turn a typed input error from the component (a `ConvexError`
 * with `{ code, message }`) into `400 { error, code }`. Anything else still fails the action.
 */
export async function withInputErrors(
  run: () => Promise<Response>,
): Promise<Response> {
  try {
    return await run();
  } catch (error_) {
    const data: unknown =
      error_ instanceof ConvexError ? error_.data : undefined;
    if (
      typeof data === "object" &&
      data !== null &&
      "code" in data &&
      "message" in data
    ) {
      return json(
        // eslint-disable-next-line perfectionist/sort-objects -- HTTP response body; JSON key order stays as on main
        { error: String(data.message), code: String(data.code) },
        400,
      );
    }
    throw error_;
  }
}

/** An `httpAction` whose typed input errors are returned as 400 responses. */
function handle(fn: (ctx: ActionCtx, request: Request) => Promise<Response>) {
  return httpAction((ctx: ActionCtx, request) =>
    withInputErrors(() => fn(ctx, request)),
  );
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  // Compare every position, so the time taken does not depend on where they differ.
  const difference = Array.from(
    { length: a.length },
    (_, index) => Number(a.codePointAt(index)) ^ Number(b.codePointAt(index)),
  ).reduce((total, bits) => total | bits, 0);
  return difference === 0;
}

function scopeOf(value: unknown): string {
  return typeof value === "string" && value.length > 0 ? value : "default";
}

/** The stored `apiKeys` value as a string array, or `null` for any other value. */
function parseApiKeys(raw: string): null | string[] {
  try {
    const keys: unknown = JSON.parse(raw);
    return Array.isArray(keys) && keys.every((k) => typeof k === "string")
      ? keys
      : null;
  } catch {
    return null;
  }
}

/**
 * Gate a request by API key. Keys are a JSON string array stored at config
 * `(scope, "apiKeys")`. Returns an error Response on failure, else null.
 */
async function requireApiKey(
  ctx: { runQuery: (ref: never, args: never) => Promise<unknown> },
  request: Request,
  scope: string,
): Promise<null | Response> {
  const key = request.headers.get("x-api-key");
  if (!key) return error("Missing x-api-key header", 401);
  const config = await ctx.runQuery(
    api.queries.configGet as never,
    {
      key: "apiKeys",
      scope,
    } as never,
  );
  if (!config) return error("API keys not configured", 401);
  const keys = parseApiKeys(config as string);
  if (keys === null) return error("API keys misconfigured", 500);
  const matched = keys.some((stored) => timingSafeEqual(stored, key));
  if (!matched) return error("Invalid API key", 401);
  return null;
}

function parseJsonSafe(
  request: Request,
): Promise<{ data: unknown; ok: true } | { ok: false }> {
  return request.json().then(
    (data) => ({ data, ok: true as const }),
    () => ({ ok: false as const }),
  );
}

function getParameters(request: Request): URLSearchParams {
  return new URL(request.url).searchParams;
}

/** A numeric query param; blank or malformed values become NaN so the component rejects them. */
function numberParameter(
  parameters: URLSearchParams,
  name: string,
): number | undefined {
  const raw = parameters.get(name);
  if (raw === null) return undefined;
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

function range(
  parameters: URLSearchParams,
): undefined | { from?: number; to?: number } {
  const from = numberParameter(parameters, "from");
  const to = numberParameter(parameters, "to");
  if (from === undefined && to === undefined) return undefined;
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

const GRANULARITIES = new Set(["minute", "hour", "day"]);

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

/** Whether `value` is an array of `minute`, `hour` and `day` only. */
function isGranularityList(value: unknown): value is string[] {
  return isStringArray(value) && value.every((g) => GRANULARITIES.has(g));
}

/** Whether `props` is absent or an object that is not an array (its values are checked next). */
function isPropsShape(props: unknown): boolean {
  return (
    props === undefined || (typeof props === "object" && !Array.isArray(props))
  );
}

/** Optional fields of a track body, each passed on only when it has the right type. */
function optionalTrackFields(body: Record<string, unknown>) {
  return {
    dedupeKey: typeof body.dedupeKey === "string" ? body.dedupeKey : undefined,
    sampleRate:
      typeof body.sampleRate === "number" ? body.sampleRate : undefined,
    sessionRef:
      typeof body.sessionRef === "string" ? body.sessionRef : undefined,
    subjectRef:
      typeof body.subjectRef === "string" ? body.subjectRef : undefined,
    ts: typeof body.ts === "number" ? body.ts : undefined,
  };
}

/**
 * The `track` mutation arguments of a request body, or the 400 response naming the first
 * field that is wrong (`name`, then `dimensions`, `props` and `granularities`).
 */
function trackArguments(
  body: Record<string, unknown>,
  scope: string,
): Record<string, unknown> | Response {
  if (typeof body.name !== "string" || body.name.length === 0) {
    return error("name is required");
  }
  if (!isStringArray(body.dimensions)) {
    return error("dimensions (string[]) is required");
  }
  const props = body.props ?? undefined;
  if (!isPropsShape(props)) {
    return error("props must be a flat object of scalar values");
  }
  if (props !== undefined) assertProps(props as Record<string, unknown>);
  const granularities = body.granularities ?? ["day"];
  if (!isGranularityList(granularities)) {
    return error("granularities must be an array of minute, hour, or day");
  }
  return {
    ...optionalTrackFields(body),
    dimensions: body.dimensions,
    granularities,
    name: body.name,
    props,
    scope,
  };
}

export const trackEndpoint = handle(async (ctx, request) => {
  const parsed = await parseJsonSafe(request);
  if (!parsed.ok) return error("Invalid JSON body");
  if (
    typeof parsed.data !== "object" ||
    parsed.data === null ||
    Array.isArray(parsed.data)
  ) {
    return error("Body must be a JSON object");
  }
  const body = parsed.data as Record<string, unknown>;

  const scope = scopeOf(body.scope);
  const authError = await requireApiKey(ctx, request, scope);
  if (authError) return authError;

  const args = trackArguments(body, scope);
  if (args instanceof Response) return args;
  const result = await ctx.runMutation(
    api.mutations.track as never,
    args as never,
  );

  return json({ result }, 201);
});

export const metricEndpoint = handle(async (ctx, request) => {
  const parameters = getParameters(request);
  const scope = scopeOf(parameters.get("scope"));
  const authError = await requireApiKey(ctx, request, scope);
  if (authError) return authError;

  const name = parameters.get("name");
  if (!name) return error("name parameter required");
  const dim = parameters.get("dim");
  const value = parameters.get("val");

  const result = await ctx.runQuery(
    api.queries.metric as never,
    {
      name,
      range: range(parameters),
      scope,
      where: dim !== null && value !== null ? { dim, val: value } : undefined,
    } as never,
  );

  return json(Object.assign({ name }, result));
});

export const topEndpoint = handle(async (ctx, request) => {
  const parameters = getParameters(request);
  const scope = scopeOf(parameters.get("scope"));
  const authError = await requireApiKey(ctx, request, scope);
  if (authError) return authError;

  const name = parameters.get("name");
  const dimension = parameters.get("dimension");
  if (!name) return error("name parameter required");
  if (!dimension) return error("dimension parameter required");

  const result = await ctx.runQuery(
    api.queries.top as never,
    {
      dimension,
      limit: numberParameter(parameters, "limit"),
      name,
      range: range(parameters),
      scope,
    } as never,
  );

  return json(result);
});

export const timeseriesEndpoint = handle(async (ctx, request) => {
  const parameters = getParameters(request);
  const scope = scopeOf(parameters.get("scope"));
  const authError = await requireApiKey(ctx, request, scope);
  if (authError) return authError;

  const name = parameters.get("name");
  if (!name) return error("name parameter required");
  const granularity = parameters.get("granularity") ?? "day";
  if (!GRANULARITIES.has(granularity)) {
    return error("granularity must be minute, hour, or day");
  }

  const result = await ctx.runQuery(
    api.queries.timeseries as never,
    {
      granularity,
      name,
      range: range(parameters) ?? {},
      scope,
    } as never,
  );

  return json(result);
});

export const uniquesEndpoint = handle(async (ctx, request) => {
  const parameters = getParameters(request);
  const scope = scopeOf(parameters.get("scope"));
  const authError = await requireApiKey(ctx, request, scope);
  if (authError) return authError;

  const granularity = parameters.get("granularity") ?? "day";
  if (!GRANULARITIES.has(granularity)) {
    return error("granularity must be minute, hour, or day");
  }

  const result = await ctx.runQuery(
    api.queries.uniques as never,
    {
      granularity,
      range: range(parameters) ?? {},
      scope,
    } as never,
  );

  return json(result);
});

/**
 * Lean generic HTTP surface. Routes are namespaced under the host's chosen
 * `httpPrefix` when the component is mounted with one. All routes require an
 * `x-api-key` matching the JSON-array config at `(scope, "apiKeys")`.
 */
const http = httpRouter();
http.route({ handler: trackEndpoint, method: "POST", path: "/track" });
http.route({ handler: metricEndpoint, method: "GET", path: "/metric" });
http.route({ handler: topEndpoint, method: "GET", path: "/top" });
http.route({ handler: timeseriesEndpoint, method: "GET", path: "/timeseries" });
http.route({ handler: uniquesEndpoint, method: "GET", path: "/uniques" });

export default http;
