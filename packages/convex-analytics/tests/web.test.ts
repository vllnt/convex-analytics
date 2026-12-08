import { describe, expect, it, vi } from "vitest";

import type { Scalar } from "../src/shared.js";
import {
  geoFromHeaders,
  parseUserAgent,
  trackPageview,
  webDimensions,
} from "../src/web/index.js";

import { defined, range } from "./test-helpers.js";

const CHROME =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const FIREFOX =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0";
const EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1";
const ANDROID_PHONE =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const ANDROID_TABLET =
  "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const BOT = "Googlebot/2.1 (+http://www.google.com/bot.html)";
const LINUX_GENERIC = "Mozilla/5.0 (X11; Linux x86_64) Gecko";

describe("web preset — webDimensions", () => {
  it("is the standard web rollup dimension list", () => {
    expect(webDimensions).toEqual([
      "path",
      "referrer",
      "device",
      "browser",
      "os",
      "country",
      "utmSource",
      "utmMedium",
      "utmCampaign",
    ]);
  });
});

// The device rules used to be these regexes; they backtrack quadratically on
// input with a long run of "android" (code scanning js/polynomial-redos).
const regexDevice = (ua: string): string => {
  if (/bot|crawler|spider/i.test(ua)) return "bot";
  if (/iPhone|Android.*Mobile/i.test(ua)) return "mobile";
  if (/iPad|Android(?!.*Mobile)/i.test(ua)) return "tablet";
  return "desktop";
};

describe("web preset — parseUserAgent", () => {
  it("returns device, browser and os in main's key order", () => {
    expect(Object.keys(parseUserAgent(CHROME))).toEqual([
      "device",
      "browser",
      "os",
    ]);
  });

  it("buckets browsers", () => {
    expect(parseUserAgent(CHROME).browser).toBe("Chrome");
    expect(parseUserAgent(FIREFOX).browser).toBe("Firefox");
    expect(parseUserAgent(EDGE).browser).toBe("Edge");
    expect(parseUserAgent(SAFARI).browser).toBe("Safari");
    expect(parseUserAgent("nonsense").browser).toBe("Other");
  });

  it("buckets operating systems", () => {
    expect(parseUserAgent(FIREFOX).os).toBe("Windows");
    expect(parseUserAgent(SAFARI).os).toBe("macOS");
    expect(parseUserAgent(IPHONE).os).toBe("iOS");
    expect(parseUserAgent(ANDROID_PHONE).os).toBe("Android");
    expect(parseUserAgent(LINUX_GENERIC).os).toBe("Linux");
    expect(parseUserAgent("nonsense").os).toBe("Other");
  });

  it("treats an unrecognised user agent as a desktop device", () => {
    expect(parseUserAgent("nonsense").device).toBe("desktop");
  });

  it("buckets devices", () => {
    expect(parseUserAgent(BOT).device).toBe("bot");
    expect(parseUserAgent(IPHONE).device).toBe("mobile");
    expect(parseUserAgent(ANDROID_PHONE).device).toBe("mobile");
    expect(parseUserAgent(IPAD).device).toBe("tablet");
    expect(parseUserAgent(ANDROID_TABLET).device).toBe("tablet");
    expect(parseUserAgent(CHROME).device).toBe("desktop");
  });

  it("buckets a long repeated 'android' user agent in linear time", () => {
    const slow = "android".repeat(50_000);
    for (const [ua, device] of [
      [slow, "tablet"],
      [`${slow}mobile`, "mobile"],
      [`${slow}\nmobile`, "tablet"],
    ] as const) {
      const start = performance.now();
      expect(parseUserAgent(ua).device).toBe(device);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });

  it("buckets devices exactly like the former regexes", () => {
    const table = [
      CHROME,
      SAFARI,
      FIREFOX,
      EDGE,
      IPHONE,
      IPAD,
      ANDROID_PHONE,
      ANDROID_TABLET,
      BOT,
      LINUX_GENERIC,
      "",
      "nonsense",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
      "Mozilla/5.0 (Android 14; Tablet; rv:133.0) Gecko/133.0 Firefox/133.0",
      "Mozilla/5.0 (Linux; Android 13; SM-T870) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "Mozilla/5.0 (iPod touch; CPU iPhone OS 17_0 like Mac OS X)",
      "ANDROID MOBILE",
      "android mobile",
      "AnDrOiD x MoBiLe",
      "mobile android",
      "androidmobile",
      "android",
      "ipad",
      "IPHONE",
      "android mobile android",
      "Android\nMobile",
      "Android\rMobile",
      "Android\u2028Mobile",
      "Android\u2029Mobile",
      "Android Mobile\nAndroid",
      "Android\nAndroid Mobile",
      "Android\u0085Mobile",
      "Android\tMobile",
      "\u0130Phone",
      "\u0130Pad",
      "Andro\u0130d Mobile",
      "Android \u212Aobile",
      "Android Mob\u0131le",
      "\uFF21ndroid Mobile",
      "Androi\u0307d Mobile",
    ];
    for (const ua of table) {
      expect(parseUserAgent(ua).device, JSON.stringify(ua)).toBe(
        regexDevice(ua),
      );
    }
    // Seeded fuzz over the tokens that decide the result.
    const parts = [
      "android",
      "ANDROID",
      "Mobile",
      "mobile",
      "iphone",
      "iPad",
      "bot",
      "x",
      " ",
      "\n",
      "\r",
      "\u2028",
      "\u2029",
      "\u0130",
      "\u212A",
      "andr",
      "oid",
      "mob",
      "ile",
    ];
    let seed = 42;
    const next = (): number => (seed = (seed * 48_271) % 2_147_483_647);
    range(0, 5000).forEach(() => {
      const ua = range(0, next() % 8)
        .map(() => parts[next() % parts.length])
        .join("");
      expect(parseUserAgent(ua).device, JSON.stringify(ua)).toBe(
        regexDevice(ua),
      );
    });
  });
});

describe("web preset — geoFromHeaders", () => {
  it("reads Vercel geo headers from a plain record (case-insensitive)", () => {
    const geo = geoFromHeaders({
      "X-Vercel-IP-City": "San Francisco",
      "X-Vercel-IP-Country": "US",
      "x-vercel-ip-country-region": "CA",
    });
    expect(geo).toEqual({ city: "San Francisco", country: "US", region: "CA" });
  });

  it("returns country, region and city in main's key order", () => {
    const geo = geoFromHeaders({
      "X-Vercel-IP-City": "Paris",
      "X-Vercel-IP-Country": "FR",
      "X-Vercel-IP-Country-Region": "IDF",
    });
    expect(Object.keys(geo)).toEqual(["country", "region", "city"]);
  });

  it("reads Cloudflare country from a Headers instance and omits absent fields", () => {
    const headers = new Headers({ "CF-IPCountry": "FR" });
    expect(geoFromHeaders(headers)).toEqual({ country: "FR" });
  });

  it("prefers CF-IPCountry over the Vercel country header", () => {
    const geo = geoFromHeaders({
      "CF-IPCountry": "DE",
      "X-Vercel-IP-Country": "US",
    });
    expect(geo.country).toBe("DE");
  });

  it("defaults country to 'unknown' when no geo header is present", () => {
    expect(geoFromHeaders({})).toEqual({ country: "unknown" });
  });
});

type Captured = {
  ctx: unknown;
  name: string;
  opts: {
    dedupeKey?: string;
    props?: Record<string, Scalar>;
    scope?: string;
    sessionRef?: string;
    subjectRef?: string;
    ts?: number;
  };
};

function fakeClient() {
  const calls: Captured[] = [];
  const track = vi.fn(
    (ctx: unknown, name: string, options: Captured["opts"]) => {
      calls.push({ ctx, name, opts: options });
      return Promise.resolve("tracked" as const);
    },
  );
  return { calls, client: { track } };
}

describe("web preset — trackPageview", () => {
  it("builds full web props from ua + headers + utm and forwards refs", async () => {
    const { calls, client } = fakeClient();
    const ctx = { marker: true };
    const result = await trackPageview(client, ctx, {
      dedupeKey: "dk",
      headers: { "X-Vercel-IP-City": "NYC", "X-Vercel-IP-Country": "US" },
      path: "/pricing",
      referrer: "https://google.com",
      scope: "web",
      sessionRef: "s1",
      subjectRef: "u1",
      ts: 123,
      ua: ANDROID_PHONE,
      utm: { campaign: "launch", medium: "email", source: "newsletter" },
    });

    expect(result).toBe("tracked");
    expect(calls).toHaveLength(1);
    const call = defined(calls[0]);
    expect(call.ctx).toBe(ctx);
    expect(call.name).toBe("page_view");
    expect(call.opts).toEqual({
      dedupeKey: "dk",
      props: {
        browser: "Chrome",
        city: "NYC",
        country: "US",
        device: "mobile",
        os: "Android",
        path: "/pricing",
        referrer: "https://google.com",
        utmCampaign: "launch",
        utmMedium: "email",
        utmSource: "newsletter",
      },
      scope: "web",
      sessionRef: "s1",
      subjectRef: "u1",
      ts: 123,
    });
  });

  it("omits ua/geo/utm props and optional refs when not provided", async () => {
    const { calls, client } = fakeClient();
    await trackPageview(client, {}, { path: "/" });
    expect(calls[0]?.opts).toEqual({ props: { path: "/" } });
  });

  it("includes region when the geo header carries it", async () => {
    const { calls, client } = fakeClient();
    await trackPageview(
      client,
      {},
      {
        headers: { "CF-IPCountry": "GB", "X-Vercel-IP-Country-Region": "ENG" },
        path: "/x",
      },
    );
    expect(calls[0]?.opts.props).toEqual({
      country: "GB",
      path: "/x",
      region: "ENG",
    });
  });

  it("adds only the utm keys that are set", async () => {
    const { calls, client } = fakeClient();
    await trackPageview(client, {}, { path: "/x", utm: { source: "x" } });
    expect(calls[0]?.opts.props).toEqual({ path: "/x", utmSource: "x" });
  });
});
