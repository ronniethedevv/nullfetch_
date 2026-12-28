import { describe, expect, it } from "vitest";
import {
  INFO_PATH,
  askSite,
  cheapest,
  describeAnswer,
  isSameListing,
  publicOrigin,
  readSiteInfo,
  readSiteReport,
  whatIsMissing,
} from "../src/index.ts";

const VAULT = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207";
const INFO = {
  origin: "https://api.example.com",
  docs: "https://docs.example.com/start",
  listing: { chainId: 97, vault: VAULT, apiId: "10" },
  routes: [
    { method: "POST", path: "/rpc", price: "0.001 cUSDC", units: 1 },
    { method: "any", path: "/v1/*", price: "0.005 cUSDC", units: 5 },
  ],
};

const ORIGIN = "https://api.example.com";

/** A site that answers like this, and what it was asked. */
function site(answer: () => Response) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    return answer();
  }) as typeof globalThis.fetch;
  return { asked, fetch };
}

/** A body that hands out `piece` for as long as anyone reads. */
function endless(piece: string): { body: ReadableStream<Uint8Array>; pulled: () => number } {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new TextEncoder().encode(piece));
    },
  });
  return { body, pulled: () => pulled };
}

describe("asking a site which listing is its own", () => {
  it("reads the listing, the routes and the docs from the gate's free page", async () => {
    const { asked, fetch } = site(() => Response.json(INFO));

    expect(await askSite(ORIGIN, { fetch })).toEqual({
      listing: { chainId: 97, vault: VAULT, apiId: 10n },
      routes: [
        { method: "POST", path: "/rpc", units: 1 },
        { method: "any", path: "/v1/*", units: 5 },
      ],
      examples: [],
      docs: "https://docs.example.com/start",
    });
    expect(asked.map(({ url }) => url)).toEqual([`${ORIGIN}${INFO_PATH}`]);
  });

  // An open redirect on the real site would otherwise let a copy answer in its name.
  it("does not follow a redirect", async () => {
    const { asked, fetch } = site(() => new Response(JSON.stringify(INFO), { status: 302 }));

    expect(await askSite(ORIGIN, { fetch })).toBeUndefined();
    expect(asked[0]?.init?.redirect).toBe("manual");
  });

  it("takes an error, a page that is not JSON and no connection as no answer", async () => {
    const answers = [
      () => Response.json(INFO, { status: 503 }),
      () => new Response("<html></html>"),
      () => new Response(null),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const answer of answers) expect(await askSite(ORIGIN, { fetch: site(answer).fetch })).toBeUndefined();
  });

  it("stops reading an answer that never ends", async () => {
    const { body, pulled } = endless("x".repeat(16_384));

    expect(await askSite(ORIGIN, { fetch: site(() => new Response(body)).fetch })).toBeUndefined();
    expect(pulled()).toBeLessThan(10);
  });

  it("puts a limit on the time as well", async () => {
    const { asked, fetch } = site(() => Response.json(INFO));

    await askSite(ORIGIN, { fetch, timeoutMs: 1 });

    const signal = asked[0]?.init?.signal;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signal?.aborted).toBe(true);
  });
});

describe("what a site may say", () => {
  it("needs a whole listing: chain, vault and number", () => {
    for (const listing of [
      undefined,
      null,
      "10",
      { chainId: 97, vault: VAULT },
      { chainId: "97", vault: VAULT, apiId: "10" },
      { chainId: 97, vault: "0x1234", apiId: "10" },
      { chainId: 97, vault: VAULT, apiId: 10 },
      { chainId: 97, vault: VAULT, apiId: "0" },
      { chainId: 97, vault: VAULT, apiId: "010" },
      { chainId: 97, vault: VAULT, apiId: "0xa" },
    ]) {
      expect(readSiteInfo({ ...INFO, listing }), JSON.stringify(listing)).toBeUndefined();
    }
    for (const value of [undefined, null, 1, "x", []]) expect(readSiteInfo(value)).toBeUndefined();
  });

  it("keeps the listing when the rest is missing or wrong, and drops what is wrong", () => {
    const listing = { chainId: 97, vault: VAULT, apiId: 10n };
    expect(readSiteInfo({ listing: INFO.listing })).toEqual({ listing, routes: [], examples: [] });
    expect(
      readSiteInfo({
        listing: INFO.listing,
        docs: "javascript:alert(1)",
        routes: [
          null,
          { method: "GET", path: "https://elsewhere.example", units: 1 },
          { method: "GET", path: "/a\u202eb", units: 1 },
          { method: "GET", path: `/${"a".repeat(400)}`, units: 1 },
          { method: "<b>", path: "/a", units: 1 },
          { method: "GET", path: "/a", units: 0 },
          { method: "GET", path: "/a", units: "2" },
          { method: "GET", path: "/kept", units: 2 },
        ],
      }),
    ).toEqual({ listing, routes: [{ method: "GET", path: "/kept", units: 2 }], examples: [] });
    expect(readSiteInfo({ ...INFO, routes: Array(500).fill(INFO.routes[0]) })?.routes).toHaveLength(100);
  });

  const CALL = { description: "A search.", method: "POST", path: "/v1/search?page=2", units: 5 };

  it("can describe the API and show how it is called", () => {
    const said = {
      description: "Weather for any city.",
      limits: "60 calls a minute.",
      notCharged: "4xx and 5xx",
      maxBodyBytes: 1_048_576,
      takingCalls: false,
      apiLearnsWhoIsCalling: false,
      takesX402: true,
      signsReceipts: true,
    };
    const headers = { "content-type": "application/json" };
    const examples = [{ ...CALL, headers, body: { name: "San" }, answer: ["San Juan"], price: "0.005 cUSDC" }];

    const info = readSiteInfo({ ...INFO, ...said, examples });

    const shown = [{ ...CALL, headers, body: '{\n  "name": "San"\n}', answer: '[\n  "San Juan"\n]' }];
    expect(info).toMatchObject({ ...said, examples: shown });
    expect(info?.examples[0]).not.toHaveProperty("price");
    // The web app passes on what it read, and that is read again.
    expect(readSiteInfo({ ...info, listing: INFO.listing })).toEqual(info);
  });

  // All of it is shown to people deciding whether to pay, and any site can be made to say anything.
  it("cannot hide, reorder or flood what is read", () => {
    const flood = "a".repeat(50_000);
    const info = readSiteInfo({
      ...INFO,
      description: " Real\u202e\u200b\n\n words ",
      limits: flood,
      notCharged: "nothing at all",
      maxBodyBytes: -1,
      takingCalls: "yes",
      examples: [
        { ...CALL, body: "one\u202e\n\ttwo\u0007", answer: flood },
        { ...CALL, headers: { "x-a": "b\nc", "x y": "z", "x-n": 1 } },
        { ...CALL, headers: [], body: null, answer: "" },
        { ...CALL, description: "\u200b" },
        { ...CALL, path: "https://elsewhere.example" },
        "not a call",
      ],
    });

    expect(info?.description).toBe("Real words");
    expect(info?.limits).toHaveLength(500);
    expect(info?.examples[0]).toMatchObject({ body: "one\n\ttwo", answer: `${"a".repeat(3_999)}…` });
    expect(info?.examples[1]).toEqual({ ...CALL, headers: { "x-a": "b c" } });
    expect(info?.examples[2]).toEqual(CALL);
    expect(info?.examples).toHaveLength(3);
    for (const name of ["notCharged", "maxBodyBytes", "takingCalls"]) expect(info).not.toHaveProperty(name);
    expect(readSiteInfo({ ...INFO, examples: Array(80).fill(CALL) })?.examples).toHaveLength(50);
    // The cut falls inside the first cloud, which takes two places.
    expect(readSiteInfo({ ...INFO, description: `${"a".repeat(498)}🌧🌧` })?.description).toBe(`${"a".repeat(498)}…`);
  });

  it("does not get to say when it was asked, or how fast it answered", () => {
    const asked = { at: 1_798_000_000_000, ms: 120 };
    const site = { ...INFO, asked };

    expect(readSiteInfo(site)).not.toHaveProperty("asked");
    expect(readSiteReport({ sites: [site] }).get(ORIGIN)?.asked).toEqual(asked);
    for (const wrong of [{ at: "now", ms: 1 }, { at: 1, ms: -5 }, { at: 1 }, 120, null]) {
      const answer = readSiteReport({ sites: [{ ...site, asked: wrong }] }).get(ORIGIN);
      expect(answer?.listing.apiId, JSON.stringify(wrong)).toBe(10n);
      expect(answer, JSON.stringify(wrong)).not.toHaveProperty("asked");
    }
  });

  it("has to say what it sells and give one example call, and is told which of them is missing", () => {
    const answer = (over: object) => {
      const said = readSiteReport({ sites: [{ ...INFO, ...over }] }).get(ORIGIN);
      return said === undefined ? "no answer" : whatIsMissing(said);
    };
    const description = "Weather for any city.";
    const examples = [{ description: "Now.", method: "GET", path: "/v1/now", units: 1 }];

    expect(answer({ description, examples })).toBeUndefined();
    expect(answer({ examples })).toBe("no description");
    expect(answer({ description, examples: [] })).toBe("no example call");
    expect(answer({})).toBe("no description and no example call");
    // Neither counts when there is nothing in it.
    expect(answer({ description: " \u200b\n", examples: [{ ...examples[0], description: "" }] })).toBe(
      "no description and no example call",
    );
  });

  it("is not told an example is missing when it was the report that had no room for it", () => {
    const site = { ...INFO, description: "Weather for any city.", shortened: true };
    const said = readSiteReport({ sites: [site] }).get(ORIGIN);
    expect(said).toMatchObject({ shortened: true, examples: [] });
    expect(said && whatIsMissing(said)).toBeUndefined();
    // Only whoever made the report can say so. A site that says it of itself is not heard.
    expect(readSiteInfo(site)).not.toHaveProperty("shortened");
  });

  it("sets the cheapest price, and whether a call can cost more", () => {
    const costing = (...units: number[]) =>
      cheapest(1_000n, { routes: units.map((each) => ({ method: "GET", path: `/${each}`, units: each })) });

    expect(costing(1)).toEqual({ price: 1_000n, varies: false });
    expect(costing(3, 3)).toEqual({ price: 3_000n, varies: false });
    expect(costing(5, 1)).toEqual({ price: 1_000n, varies: true });
    // It has not said what its routes cost, so nothing is promised about them.
    for (const unknown of [costing(), cheapest(1_000n, undefined)]) {
      expect(unknown).toEqual({ price: 1_000n, varies: true });
    }
  });

  it("is the same listing only on the same chain, vault and number", () => {
    const ours = { chainId: 97, vault: VAULT, apiId: 10n } as const;
    expect(isSameListing(ours, { ...ours, vault: VAULT.toLowerCase() as typeof VAULT })).toBe(true);
    expect(isSameListing(ours, { ...ours, apiId: 11n })).toBe(false);
    expect(isSameListing(ours, { ...ours, chainId: 56 })).toBe(false);
    expect(isSameListing(ours, { ...ours, vault: `0x${"1".repeat(40)}` })).toBe(false);
  });
});

describe("whether a site is answering", () => {
  const NOW = 1_800_000_000_000;
  const MINUTE = 60_000;

  it("says how fast an answer was and always how long ago", () => {
    const answer = (ms: number, ago: number) => describeAnswer({ asked: { at: NOW - ago, ms } }, NOW);
    expect(answer(240, 0)).toEqual({ live: true, text: "Answered in 240 ms, just now" });
    expect(answer(999, MINUTE)).toEqual({ live: true, text: "Answered in 999 ms, 1 minute ago" });
    expect(answer(1_000, 11 * MINUTE)).toEqual({ live: true, text: "Answered in 1.0 s, 11 minutes ago" });
    expect(answer(240, 15 * MINUTE)).toEqual({ live: false, text: "Answered in 240 ms, 15 minutes ago" });

    const ago = (minutes: number) => answer(1, minutes * MINUTE)?.text.slice("Answered in 1 ms, ".length);
    expect([ago(0.9), ago(59), ago(60), ago(1_439)]).toEqual([
      "just now",
      "59 minutes ago",
      "1 hour ago",
      "23 hours ago",
    ]);
    expect([ago(1_440), ago(3_000)]).toEqual(["1 day ago", "2 days ago"]);
    // Two clocks that disagree must not put it in the future.
    expect(ago(-5)).toBe("just now");
  });

  it("does not call a site live that turns calls away, or that nobody timed", () => {
    const asked = { at: NOW, ms: 240 };
    expect(describeAnswer({ asked, takingCalls: false }, NOW)).toEqual({
      live: false,
      text: "Not taking calls when asked just now",
    });
    expect(describeAnswer({ asked, takingCalls: true }, NOW)?.live).toBe(true);
    expect(describeAnswer({ takingCalls: true }, NOW)).toBeUndefined();
  });
});

describe("where a listing can be asked", () => {
  it("is its origin, over https, at a public name", () => {
    expect(publicOrigin("https://API.Example.com/rpc?x=1")).toBe("https://api.example.com");
    expect(publicOrigin("https://api.example.com:8443/rpc")).toBe("https://api.example.com:8443");
    // Shown the way it is really spelled, so letters from another alphabet cannot pass for these.
    expect(publicOrigin("https://\u0430pi.example.com")).toBe("https://xn--pi-6kc.example.com");
  });

  it("is nowhere for an address that only means something inside someone's network", () => {
    for (const endpoint of [
      "http://api.example.com/",
      "https://127.0.0.1/",
      "https://localhost/",
      "https://api.localhost/",
      "https://10.0.0.1/",
      "https://169.254.169.254/latest/meta-data",
      "https://0x7f.1/",
      "https://2130706433/",
      "https://[::1]/",
      "https://[fd00::1]/",
      "https://router/",
      "https://router.lan/",
      "https://metadata.google.internal/",
      "https://metadata.google.internal./",
      "javascript:alert(1)",
      "not an address",
      "",
    ]) {
      expect(publicOrigin(endpoint), endpoint).toBeUndefined();
    }
  });
});
