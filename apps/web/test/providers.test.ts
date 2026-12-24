import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSiteReport } from "@nullfetch/client";
import type { SiteInfo } from "@nullfetch/client";
import { apiFromHash } from "../src/lib/approve-link.ts";
import {
  canApprove,
  checkProviders,
  describeCheck,
  matchesSearch,
  optionLabel,
  providerLink,
  splitByCheck,
} from "../src/lib/providers.ts";
import type { SiteCheck } from "../src/lib/providers.ts";
import { createProvidersHandler } from "../src/server/providers.ts";

const VAULT = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207";
const SELLER = "0xBfaB70789367F3eF5f9cBE84608b8f62Af557614";
const IMPOSTOR = "0x6666666666666666666666666666666666666666";
const DEPLOYMENT = { chainId: 97, vault: VAULT } as const;
const ORIGIN = "https://api.example.com";

function listing(apiId: bigint, over: { endpoint?: string; name?: string; owner?: string; active?: boolean } = {}) {
  return {
    apiId,
    owner: SELLER,
    settler: over.owner ?? SELLER,
    pricePerCall: 1000n,
    active: true,
    name: "Example",
    endpoint: `${ORIGIN}/v1`,
    ...over,
  } as never;
}

/** What the server passes on for a site that names listing `apiId`. */
function site(apiId: string | null, over: Record<string, unknown> = {}) {
  return {
    origin: ORIGIN,
    listing: apiId === null ? null : { chainId: 97, vault: VAULT, apiId },
    routes: [{ method: "GET", path: "/v1/*", units: 2 }],
    docs: null,
    ...over,
  };
}

function checkOf(apiId: bigint, report: Parameters<typeof checkProviders>[2], over = {}) {
  const [provider] = checkProviders([listing(apiId, over)], DEPLOYMENT, report);
  if (provider === undefined) throw new Error("no provider");
  return provider;
}

describe("telling a provider from a copy", () => {
  // The copy the whole check exists for: the real name and the real address, someone else's settler. The
  // vault takes the registration, and lets that settler charge the whole of what a buyer sets aside.
  it("confirms the listing the site names, and not a copy of it", () => {
    const report = readSiteReport({ sites: [site("10")] });
    const [real, copy] = checkProviders([listing(10n), listing(11n, { owner: IMPOSTOR })], DEPLOYMENT, report);

    expect(real).toMatchObject({ check: "confirmed", site: "api.example.com", routes: [{ path: "/v1/*", units: 2 }] });
    expect(copy).toMatchObject({ check: "other", names: 10n, routes: [] });
  });

  it("gains nothing for a copy that was registered first", () => {
    const report = readSiteReport({ sites: [site("11")] });
    expect(checkOf(10n, report).check).toBe("other");
    expect(checkOf(11n, report).check).toBe("confirmed");
  });

  it("does not confirm the same number on another chain or another vault", () => {
    for (const listing of [
      { chainId: 56, vault: VAULT, apiId: "10" },
      { chainId: 97, vault: IMPOSTOR, apiId: "10" },
    ]) {
      const provider = checkOf(10n, readSiteReport({ sites: [site("10", { listing })] }));
      expect(provider.check).toBe("other");
      expect(provider.names).toBeUndefined();
      expect(describeCheck(provider).text).toContain("on another contract");
    }
  });

  it("confirms nothing it has not been told", () => {
    const report = readSiteReport({ sites: [site(null)] });
    expect(checkOf(10n, report).check).toBe("unanswered");
    expect(checkOf(10n, "checking").check).toBe("checking");
    expect(checkOf(10n, undefined).check).toBe("unknown");
    expect(checkOf(10n, readSiteReport({ sites: [] })).check).toBe("unknown");
    // One site's answer is no answer about another, a subdomain and another port included.
    for (const endpoint of [
      "https://example.com/v1",
      "https://a.api.example.com/v1",
      "https://api.example.com:8443/",
    ]) {
      expect(checkOf(10n, readSiteReport({ sites: [site("10")] }), { endpoint }).check, endpoint).toBe("unknown");
    }
  });

  it("never confirms an address that only works on the seller's own machine", () => {
    const report = readSiteReport({ sites: [site("10", { origin: "http://127.0.0.1:8787" })] });
    expect(checkOf(10n, report, { endpoint: "http://127.0.0.1:8787/rpc" })).toMatchObject({
      check: "private",
      site: "http://127.0.0.1:8787/rpc",
    });
    expect(checkOf(10n, report, { endpoint: "javascript:alert(1)" }).check).toBe("private");
  });

  it("refuses an answer that is not a report", () => {
    for (const value of [{}, { sites: "x" }, { error: "listings_unavailable" }]) {
      expect(() => readSiteReport(value)).toThrow();
    }
  });
});

describe("how a listing is shown", () => {
  it("spells a lookalike address the way it is really spelled", () => {
    const provider = checkOf(10n, undefined, { endpoint: "https://\u0430pi.example.com/v1" });
    expect(provider.site).toBe("xn--pi-6kc.example.com");
  });

  it("drops the characters that would reverse or hide part of a name", () => {
    expect(checkOf(10n, undefined, { name: "Exa\u202emple\u200b\n" }).name).toBe("Example");
  });

  it("cuts a long address in a menu from the front, because the end says whose it is", () => {
    const long = "api.example.com.an-ordinary-looking-page.free-hosting.example";
    const label = optionLabel({ apiId: 7n, site: long, name: "Example" });
    expect(label).toContain("free-hosting.example, Example (#7)");
    expect(label.startsWith("…")).toBe(true);
    expect(label).not.toContain("api.example.com");
    expect(optionLabel({ apiId: 10n, site: "api.example.com", name: "Example" })).toBe(
      "api.example.com, Example (#10)",
    );
  });

  it("puts confirmed listings first, by address, and never one of the others among them", () => {
    const sites = ["b", "a", "c"].map((name, index) =>
      site(String(index + 1), {
        origin: `https://${name}.example.com`,
        listing: name === "c" ? null : { chainId: 97, vault: VAULT, apiId: String(index + 1) },
      }),
    );
    const listings = ["b", "a", "c", "a"].map((name, index) =>
      listing(BigInt(index + 1), { endpoint: `https://${name}.example.com` }),
    );
    const { confirmed, rest } = splitByCheck(checkProviders(listings, DEPLOYMENT, readSiteReport({ sites })));
    expect(confirmed.map(({ apiId }) => apiId)).toEqual([2n, 1n]);
    expect(rest.map(({ apiId, check }) => [apiId, check])).toEqual([
      [4n, "other"],
      [3n, "unanswered"],
    ]);
  });

  it("finds a listing by address, name, route, owner or number", () => {
    const provider = checkOf(10n, readSiteReport({ sites: [site("10")] }), { name: "Weather data" });
    for (const search of ["", "EXAMPLE.com", "weather", "data api.", "/v1/", "get /v1", "0xbfab", "#10"]) {
      expect(matchesSearch(provider, search), search).toBe(true);
    }
    expect(matchesSearch(provider, "weather maps")).toBe(false);
  });

  it("has words for every answer, and only one of them is good news", () => {
    const checks: SiteCheck[] = ["confirmed", "other", "unanswered", "private", "checking", "unknown"];
    const good = checks.filter((check) => describeCheck({ check, site: "api.example.com" }).tone === "ok");
    expect(good).toEqual(["confirmed"]);
  });
});

describe("what can be approved", () => {
  const report = readSiteReport({ sites: [site("10"), site(null, { origin: "https://quiet.example.com" })] });

  it("is a confirmed listing at once, and a copy never", () => {
    expect(canApprove(checkOf(10n, report), undefined)).toBe(true);
    const copy = checkOf(11n, report);
    expect(canApprove(copy, undefined)).toBe(false);
    expect(canApprove(copy, 11n)).toBe(false);
  });

  it("is any other only once the buyer has said they know that very one", () => {
    const others = [
      checkOf(12n, report, { endpoint: "https://quiet.example.com" }),
      checkOf(12n, report, { endpoint: "http://127.0.0.1:8787/rpc" }),
      checkOf(12n, undefined),
    ];
    for (const other of others) {
      expect(canApprove(other, undefined), other.check).toBe(false);
      expect(canApprove(other, 10n), other.check).toBe(false);
      expect(canApprove(other, 12n), other.check).toBe(true);
    }
  });

  it("is nothing while the answer is on its way, and nothing that is paused", () => {
    expect(canApprove(checkOf(10n, "checking"), 10n)).toBe(false);
    expect(canApprove(checkOf(10n, report, { active: false }), 10n)).toBe(false);
  });
});

describe("a link to a listing", () => {
  it("chooses the listing on either page", () => {
    expect(apiFromHash("#/providers?api=10")).toBe(10n);
    expect(apiFromHash("#/buyer?api=10")).toBe(10n);
    expect(apiFromHash(new URL(providerLink(10n, "https://app.example.com")).hash)).toBe(10n);
  });

  it("chooses nothing when it is not a listing number", () => {
    for (const hash of [
      "",
      "#/buyer",
      "#/buyer?api=",
      "#/buyer?api=0",
      "#/buyer?api=-1",
      "#/buyer?api=1e3",
      "#/buyer?api=0x1",
      `#/buyer?api=${"9".repeat(40)}`,
    ]) {
      expect(apiFromHash(hash), hash).toBeUndefined();
    }
  });

  // Whoever sends an agent's link is asking to spend a budget. They do not also get to say where.
  it("does not choose for the buyer in a link from an agent", () => {
    expect(apiFromHash(`#/buyer?app=${SELLER}&api=11`)).toBeUndefined();
    expect(apiFromHash("#/buyer?api=11&app=")).toBeUndefined();
  });
});

describe("the server's part of it", () => {
  const info = (apiId: bigint): SiteInfo => ({ listing: { ...DEPLOYMENT, apiId }, routes: [] });

  it("asks each public site once, whatever the number of listings that name it", async () => {
    const asked: string[] = [];
    const answer = await createProvidersHandler({
      endpoints: async () => [
        `${ORIGIN}/v1`,
        `${ORIGIN}/other`,
        "https://quiet.example.com",
        "http://127.0.0.1:8787/rpc",
        "https://169.254.169.254/latest",
        "https://metadata.google.internal/",
        "not an address",
      ],
      ask: async (origin) => {
        asked.push(origin);
        return origin === ORIGIN ? info(10n) : undefined;
      },
    })();

    expect(asked).toEqual([ORIGIN, "https://quiet.example.com"]);
    const report = readSiteReport(await answer.json());
    expect(report.get(ORIGIN)).toEqual(info(10n));
    expect(report.has("https://quiet.example.com")).toBe(true);
    expect(report.get("https://quiet.example.com")).toBeUndefined();
  });

  it("shares one round of questions between everyone who asks within a minute", async () => {
    let now = 0;
    let rounds = 0;
    const handler = createProvidersHandler({
      endpoints: async () => [ORIGIN],
      ask: async () => {
        rounds += 1;
        return info(10n);
      },
      now: () => now,
    });

    await Promise.all([handler(), handler(), handler()]);
    now = 59_000;
    expect((await handler()).headers.get("cache-control")).toContain("s-maxage=60");
    expect(rounds).toBe(1);
    now = 60_000;
    await handler();
    expect(rounds).toBe(2);
  });

  it("says the chain could not be read, keeps nothing of it, and tells nobody why", async () => {
    let fail = true;
    const handler = createProvidersHandler({
      endpoints: async () => {
        if (fail) throw new Error("https://rpc.example.com/secret-key failed");
        return [ORIGIN];
      },
      ask: async () => info(10n),
    });

    const failed = await handler();
    expect(failed.status).toBe(502);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(await failed.text()).toBe('{"error":"listings_unavailable"}');
    fail = false;
    expect((await handler()).status).toBe(200);
  });

  // The host compiles each file to a `.js` beside it, and a workspace package's entry still says `.ts`, so
  // a name like this resolves in every test here and nowhere once deployed.
  it("reaches everything it runs by path, not by a workspace package's name", () => {
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, from] of readFileSync(file, "utf8").matchAll(
        /^(?:import|export) (?!type )[^;]*?from "([^"]+)"/gms,
      )) {
        if (from === undefined) continue;
        expect(from, file).not.toMatch(/^@nullfetch\//);
        if (from.startsWith(".") && from.endsWith(".ts")) visit(join(dirname(file), from));
      }
    };
    visit(new URL("../api/providers.ts", import.meta.url).pathname);
    expect([...seen].some((file) => file.endsWith("packages/client/src/listing.ts"))).toBe(true);
  });
});
