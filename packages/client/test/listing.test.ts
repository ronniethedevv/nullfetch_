import { describe, expect, it } from "vitest";
import { INFO_PATH, askSite, isSameListing, publicOrigin, readSiteInfo } from "../src/index.ts";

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
    expect(readSiteInfo({ listing: INFO.listing })).toEqual({ listing, routes: [] });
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
    ).toEqual({ listing, routes: [{ method: "GET", path: "/kept", units: 2 }] });
    expect(readSiteInfo({ ...INFO, routes: Array(500).fill(INFO.routes[0]) })?.routes).toHaveLength(100);
  });

  it("is the same listing only on the same chain, vault and number", () => {
    const ours = { chainId: 97, vault: VAULT, apiId: 10n } as const;
    expect(isSameListing(ours, { ...ours, vault: VAULT.toLowerCase() as typeof VAULT })).toBe(true);
    expect(isSameListing(ours, { ...ours, apiId: 11n })).toBe(false);
    expect(isSameListing(ours, { ...ours, chainId: 56 })).toBe(false);
    expect(isSameListing(ours, { ...ours, vault: `0x${"1".repeat(40)}` })).toBe(false);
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
