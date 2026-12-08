/**
 * Optional web preset for `@vllnt/convex-analytics`.
 *
 * Pure, host-side helpers — NOT part of the sandboxed component. A web host
 * opts in by passing {@link webDimensions} to the `AnalyticsClient` `dimensions`
 * config and using {@link trackPageview} to ingest page views. The generic core
 * stays domain-neutral; nothing here runs inside the component sandbox.
 *
 * @packageDocumentation
 */

import type { Scalar } from "../shared.js";

/**
 * Standard web rollup dimensions. Pass to the `AnalyticsClient` `dimensions`
 * config to opt into web breakdowns (path, referrer, device, browser, ...).
 */
export const webDimensions = [
  "path",
  "referrer",
  "device",
  "browser",
  "os",
  "country",
  "utmSource",
  "utmMedium",
  "utmCampaign",
] as const;

/** A key of {@link webDimensions}. */
export type WebDimension = (typeof webDimensions)[number];

/** Parsed user-agent facets. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface UserAgentInfo {
  browser: string;
  device: string;
  os: string;
}

/** Geo facets resolved from edge/CDN request headers. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface GeoInfo {
  city?: string;
  country: string;
  region?: string;
}

/** UTM campaign tags. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
export interface Utm {
  campaign?: string;
  medium?: string;
  source?: string;
}

function browserOf(ua: string): string {
  if (ua.includes("Firefox/")) return "Firefox";
  if (ua.includes("Edg/")) return "Edge";
  if (ua.includes("Chrome/")) return "Chrome";
  if (ua.includes("Safari/") && !ua.includes("Chrome/")) return "Safari";
  return "Other";
}

function osOf(ua: string): string {
  if (ua.includes("Windows")) return "Windows";
  if (ua.includes("iPhone") || ua.includes("iPad")) return "iOS";
  if (ua.includes("Android")) return "Android";
  if (ua.includes("Mac OS X") || ua.includes("Macintosh")) return "macOS";
  if (ua.includes("Linux")) return "Linux";
  return "Other";
}

// Same result as the former `/iPhone|Android.*Mobile/i` (mobile) and
// `/iPad|Android(?!.*Mobile)/i` (tablet), in linear time: those regexes backtrack
// quadratically on input that repeats "android". Lowercasing ASCII only matches `/i`
// without the `u` flag; splitting on line terminators matches `.`, which stops there.
function deviceOf(ua: string): string {
  if (/bot|crawler|spider/i.test(ua)) return "bot";
  const lower = ua.replaceAll(/[A-Z]+/g, (upper) => upper.toLowerCase());
  const mobile = lower.split(/[\n\r\u2028\u2029]/).some((line) => {
    const android = line.indexOf("android");
    return (
      line.includes("iphone") ||
      (android >= 0 && line.includes("mobile", android + 7))
    );
  });
  if (mobile) return "mobile";
  // Here no "android" has "mobile" after it on its line, so any "android" is a tablet.
  if (lower.includes("ipad") || lower.includes("android")) return "tablet";
  return "desktop";
}

/**
 * Parse a `User-Agent` string into device / browser / os facets.
 *
 * Pure and dependency-free — coarse buckets suitable for rollups, not exact
 * version detection. Unknown agents fall back to `"Other"` / `"desktop"`.
 *
 * @param ua - The raw `User-Agent` header value.
 * @returns Device, browser, and OS buckets.
 * @example
 * ```ts
 * parseUserAgent("Mozilla/5.0 ... Chrome/120 Safari/537");
 * // { device: "desktop", browser: "Chrome", os: "..." }
 * ```
 */
export function parseUserAgent(ua: string): UserAgentInfo {
  // eslint-disable-next-line perfectionist/sort-objects -- parseUserAgent returns this object to the host; its key order (Object.keys, JSON) stays as on main
  return { device: deviceOf(ua), browser: browserOf(ua), os: osOf(ua) };
}

function headerGetter(
  headers: Headers | Record<string, string>,
): (name: string) => string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (name) => (headers as Headers).get(name) ?? undefined;
  }
  const lower: Record<string, string> = Object.fromEntries(
    Object.entries(headers as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  return (name) => lower[name.toLowerCase()];
}

/**
 * Resolve geo facets from Cloudflare / Vercel edge request headers.
 *
 * Reads `CF-IPCountry` and the `X-Vercel-IP-*` family. Accepts either a DOM
 * `Headers` instance or a plain object (case-insensitive). Country defaults to
 * `"unknown"` when no header is present.
 *
 * @param headers - Request headers as a `Headers` instance or a plain record.
 * @returns Country (always present) plus optional region / city.
 */
export function geoFromHeaders(
  headers: Headers | Record<string, string>,
): GeoInfo {
  const get = headerGetter(headers);
  const country =
    get("CF-IPCountry") ?? get("X-Vercel-IP-Country") ?? "unknown";
  const region = get("X-Vercel-IP-Country-Region");
  const city = get("X-Vercel-IP-City");
  const info: GeoInfo = { country };
  if (region !== undefined) info.region = region;
  if (city !== undefined) info.city = city;
  return info;
}

/** A subset of the `AnalyticsClient` surface used by {@link trackPageview}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- interface vs type alias is part of the published .d.ts
interface PageviewClient {
  track(
    ctx: unknown,
    name: string,
    // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
    opts: {
      dedupeKey?: string;
      props?: Record<string, Scalar>;
      scope?: string;
      sessionRef?: string;
      subjectRef?: string;
      ts?: number;
    },
  ): Promise<unknown>;
}

/** Options for {@link trackPageview}. */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions, unicorn/prevent-abbreviations -- interface vs type alias is part of the published .d.ts; published type name; renaming it breaks importers
export interface TrackPageviewOpts {
  /** Skip if a retained (not yet pruned) event with this key exists in the scope. */
  dedupeKey?: string;
  /** Request headers — parsed for geo (country/region/city) when present. */
  headers?: Headers | Record<string, string>;
  /** The page path (e.g. `/pricing`). */
  path: string;
  /** The document referrer, if any. */
  referrer?: string;
  /** Override the client's default scope for this event. */
  scope?: string;
  sessionRef?: string;
  subjectRef?: string;
  /** Epoch-millis event time. Defaults to the component's clock when omitted. */
  ts?: number;
  /** Raw `User-Agent` header — parsed into device/browser/os when present. */
  ua?: string;
  /** UTM campaign tags. */
  utm?: Utm;
}

/**
 * The web props of a pageview, in this order: path, referrer, device, browser, os, country,
 * region, city, then the UTM tags. Each optional prop is set only when it has a value.
 */
function pageviewProps(pageview: TrackPageviewOpts): Record<string, Scalar> {
  const props: Record<string, Scalar> = { path: pageview.path };
  if (pageview.referrer !== undefined) props.referrer = pageview.referrer;
  if (pageview.ua !== undefined) {
    const ua = parseUserAgent(pageview.ua);
    props.device = ua.device;
    props.browser = ua.browser;
    props.os = ua.os;
  }
  if (pageview.headers !== undefined) {
    const geo = geoFromHeaders(pageview.headers);
    props.country = geo.country;
    if (geo.region !== undefined) props.region = geo.region;
    if (geo.city !== undefined) props.city = geo.city;
  }
  const { utm } = pageview;
  if (utm?.source !== undefined) props.utmSource = utm.source;
  if (utm?.medium !== undefined) props.utmMedium = utm.medium;
  if (utm?.campaign !== undefined) props.utmCampaign = utm.campaign;
  return props;
}

/** The `track` options of a pageview: its props, then each ref or override that is set. */
function trackOptionsOf(pageview: TrackPageviewOpts) {
  const trackOptions: {
    dedupeKey?: string;
    props: Record<string, Scalar>;
    scope?: string;
    sessionRef?: string;
    subjectRef?: string;
    ts?: number;
  } = { props: pageviewProps(pageview) };
  if (pageview.subjectRef !== undefined)
    trackOptions.subjectRef = pageview.subjectRef;
  if (pageview.sessionRef !== undefined)
    trackOptions.sessionRef = pageview.sessionRef;
  if (pageview.ts !== undefined) trackOptions.ts = pageview.ts;
  if (pageview.scope !== undefined) trackOptions.scope = pageview.scope;
  if (pageview.dedupeKey !== undefined)
    trackOptions.dedupeKey = pageview.dedupeKey;
  return trackOptions;
}

// eslint-disable-next-line write-good-comments/write-good-comments -- published TSDoc in the .d.ts; rewording it changes the declarations
/**
 * Build web `props` from a pageview (parsing UA + geo) and ingest a
 * `"page_view"` event through the generic `AnalyticsClient`.
 *
 * Host-side convenience: the component never sees web concepts — this helper
 * just assembles the {@link webDimensions}-shaped props (plus `region` / `city`,
 * which are stored but not in {@link webDimensions}) and calls
 * `client.track(ctx, "page_view", { props })`. Pair with
 * `dimensions: [...webDimensions]` on the client to get web rollups.
 *
 * @typeParam C - The `AnalyticsClient` (structural) type.
 * @param client - An `AnalyticsClient` (or compatible) instance.
 * @param ctx - The Convex mutation ctx to run `track` against.
 * @param opts - Pageview fields; `path` is required.
 * @returns The `track` result passed through from the client.
 * @example
 * ```ts
 * const analytics = new AnalyticsClient(components.analytics, { dimensions: [...webDimensions] });
 * await trackPageview(analytics, ctx, {
 *   path: "/pricing",
 *   ua: request.headers.get("user-agent") ?? undefined,
 *   headers: request.headers,
 * });
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters, @typescript-eslint/naming-convention -- the type parameter is part of the published trackPageview signature; type parameter name is emitted into the published .d.ts
export async function trackPageview<C extends PageviewClient>(
  client: C,
  ctx: unknown,
  // eslint-disable-next-line unicorn/prevent-abbreviations -- parameter name is emitted into the published .d.ts
  opts: TrackPageviewOpts,
): Promise<unknown> {
  return client.track(ctx, "page_view", trackOptionsOf(opts));
}
