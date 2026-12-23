import { describe, expect, it } from "vitest";
import {
  MAX_UINT64,
  byteLength,
  checkListing,
  gateEnv,
  gateSnippet,
  isHttpsOrigin,
  originForGate,
  problemFor,
} from "../src/lib/seller.ts";

const VAULT = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207" as const;
const SETTLER = "0xBfaB70789367F3eF5f9cBE84608b8f62Af557614";

function draft(overrides: Partial<Parameters<typeof checkListing>[0]> = {}) {
  return { name: "Weather data", endpoint: "https://api.example.com", price: 1_000n, settler: SETTLER, ...overrides };
}

describe("checking a listing before the chain does", () => {
  it("passes a sound one", () => {
    expect(checkListing(draft(), 256)).toEqual([]);
  });

  it("counts bytes, not characters, because the contract does", () => {
    // Twelve characters, well over twelve bytes.
    const emoji = "🌦".repeat(12);
    expect(byteLength(emoji)).toBeGreaterThan(emoji.length);
    expect(problemFor(checkListing(draft({ name: emoji }), 16), "name")).toMatch(/16 bytes/);
  });

  it("refuses a price of zero, which would make every session unspendable", () => {
    expect(problemFor(checkListing(draft({ price: 0n }), 256), "price")).toMatch(/zero/);
  });

  it("refuses a price past uint64", () => {
    expect(problemFor(checkListing(draft({ price: MAX_UINT64 + 1n }), 256), "price")).toMatch(/uint64/);
  });

  it("refuses the zero settler, which the contract rejects too", () => {
    expect(problemFor(checkListing(draft({ settler: `0x${"0".repeat(40)}` }), 256), "settler")).toMatch(/zero address/);
  });

  it("refuses a settler that is not an address", () => {
    expect(problemFor(checkListing(draft({ settler: "not-an-address" }), 256), "settler")).toMatch(/40 hex/);
  });

  it("refuses an endpoint that is not a bare https origin", () => {
    // The signed origin has to match byte for byte, so a path makes every buyer's signature fail.
    expect(problemFor(checkListing(draft({ endpoint: "https://api.example.com/v1" }), 256), "endpoint")).toBeDefined();
    expect(problemFor(checkListing(draft({ endpoint: "http://api.example.com" }), 256), "endpoint")).toBeDefined();
    expect(problemFor(checkListing(draft({ endpoint: "javascript:alert(1)" }), 256), "endpoint")).toBeDefined();
  });

  it("reports every bad field at once rather than one at a time", () => {
    const problems = checkListing({ name: "", endpoint: "nope", price: undefined, settler: "x" }, 256);
    expect(problems.map((problem) => problem.field).sort()).toEqual(["endpoint", "name", "price", "settler"]);
  });
});

describe("an https origin", () => {
  it("accepts a bare origin, with or without a trailing slash", () => {
    expect(isHttpsOrigin("https://api.example.com")).toBe(true);
    expect(isHttpsOrigin("https://api.example.com/")).toBe(true);
  });

  it("rejects a path, a query and a non-https scheme", () => {
    expect(isHttpsOrigin("https://api.example.com/v1")).toBe(false);
    expect(isHttpsOrigin("https://api.example.com?k=1")).toBe(false);
    expect(isHttpsOrigin("http://api.example.com")).toBe(false);
    // Both of these are the same origin the gate will see, so refusing them refused a valid
    // listing. `new URL` lowercases the host and drops a redundant `:443`.
    expect(isHttpsOrigin("https://API.Example.com")).toBe(true);
    expect(isHttpsOrigin("https://api.example.com:443")).toBe(true);
    expect(isHttpsOrigin("https://api.example.com:8443")).toBe(true);
    expect(isHttpsOrigin("https://user:pass@api.example.com")).toBe(false);
    expect(isHttpsOrigin("https://api.example.com#top")).toBe(false);
  });
});

describe("the gate settings block", () => {
  const env = gateEnv({
    apiId: 3n,
    origin: "https://api.example.com",
    upstream: "http://127.0.0.1:3000",
    rpcUrl: "https://rpc.example",
  });

  it("names only variables the demo seller actually reads", () => {
    for (const name of [
      "NF_API_ID",
      "NF_PUBLIC_ORIGIN",
      "DEMO_UPSTREAM_RPC_URL",
      "BNB_SMART_CHAIN_TESTNET_RPC_URL",
      "SETTLER_PRIVATE_KEY",
      "TRANSPORT_KEY_DERIVATION_SECRET",
    ]) {
      expect(env).toContain(name);
    }
  });

  it("leaves both secrets empty and says where they must not go", () => {
    expect(env).toMatch(/SETTLER_PRIVATE_KEY=\s*#/);
    expect(env).toMatch(/TRANSPORT_KEY_DERIVATION_SECRET=\s*#/);
    expect(env).toMatch(/\/proc/);
  });
});

describe("the gate snippet", () => {
  it("carries the chain, the vault and the api id, which is what createGate needs", () => {
    const snippet = gateSnippet({ chainId: 97, vault: VAULT, apiId: 3n, origin: "https://api.example.com" });
    expect(snippet).toContain("chainId: 97");
    expect(snippet).toContain(VAULT);
    expect(snippet).toContain("apiId: 3n");
    // `createGate` reads its state file, so it is async. Without the await a seller hands the request
    // handler a promise.
    expect(snippet).toContain("await createGate(");
  });

  it("agrees with the settings block about the origin, or one of the two causes a 401", () => {
    const origin = originForGate("http://127.0.0.1:8787/rpc").origin;
    const snippet = gateSnippet({ chainId: 97, vault: VAULT, apiId: 1n, origin });
    const env = gateEnv({ apiId: 1n, origin, upstream: "http://127.0.0.1:3000", rpcUrl: "https://rpc.example" });
    expect(snippet).toContain(`publicOrigin: '${origin}'`);
    expect(env).toContain(`NF_PUBLIC_ORIGIN=${origin}`);
  });
});

describe("the origin the gate must be given", () => {
  it("drops a path, because the origin buyers sign is bare", () => {
    const derived = originForGate("https://api.example.com/rpc");
    expect(derived.origin).toBe("https://api.example.com");
    expect(derived.warning).toMatch(/path is dropped/);
  });

  it("handles the demo listing as it is actually registered on chain 97", () => {
    // http, with a path. Copying this verbatim into NF_PUBLIC_ORIGIN rejects every request.
    const derived = originForGate("http://127.0.0.1:8787/rpc");
    expect(derived.origin).toBe("http://127.0.0.1:8787");
    expect(derived.warning).toMatch(/http/);
  });

  it("says nothing when the listing is already a bare https origin", () => {
    const derived = originForGate("https://api.example.com");
    expect(derived.origin).toBe("https://api.example.com");
    expect(derived.warning).toBeUndefined();
  });

  it("falls back rather than putting a non-URL into the settings", () => {
    expect(originForGate("not a url").origin).toBe("https://your-api.example");
    expect(originForGate("javascript:alert(1)").origin).toBe("https://your-api.example");
  });
});
