import { MAX_UINT64 } from "../src/lib/format.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { loadGateConfig } from "../../../packages/gate/src/config.ts";
import {
  byteLength,
  checkListing,
  DESCRIPTION_FILE,
  GATE_COMMANDS,
  gateEnv,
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

  const filled = env
    .replace("SETTLER_PRIVATE_KEY=", `SETTLER_PRIVATE_KEY=0x${"1".repeat(64)}`)
    .replace("TRANSPORT_KEY_DERIVATION_SECRET=", `TRANSPORT_KEY_DERIVATION_SECRET=${"a".repeat(64)}`);

  // Read the way `npm run gate` reads it, comments and all, by the code that will read it.
  it("starts a gate once the two secrets are filled in", () => {
    expect(loadGateConfig(parseEnv(filled))).toMatchObject({
      apiId: 3n,
      publicOrigin: "https://api.example.com",
      upstreamUrl: "http://127.0.0.1:3000",
      rpcUrl: "https://rpc.example",
      routes: ["GET /v1/*"],
      upstreamHeaders: {},
    });
  });

  it("starts with the description offered beside it, as a file", () => {
    const folder = mkdtempSync(join(tmpdir(), "nullfetch-seller-"));
    try {
      const file = join(folder, "api.json");
      writeFileSync(file, DESCRIPTION_FILE);
      const { about } = loadGateConfig({ ...parseEnv(filled), NF_DESCRIPTION: file });
      expect(about).toMatchObject({
        description: "Weather for any city.",
        limits: "60 calls a minute.",
        examples: [{ method: "GET", path: "/v1/now?city=Lagos", units: 1n, answer: { celsius: 31 } }],
      });
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("does not start until they are", () => {
    expect(() => loadGateConfig(parseEnv(env))).toThrow(/SETTLER_PRIVATE_KEY is not set/);
  });

  it("names only settings the gate reads", () => {
    const source = readFileSync(new URL("../../../packages/gate/src/config.ts", import.meta.url), "utf8");
    const names = Object.keys(parseEnv(env));
    expect(names.length).toBe(8);
    for (const name of names) expect(source, name).toContain(`"${name}"`);
  });

  it("leaves both secrets empty and says where they must not go", () => {
    expect(env).toMatch(/SETTLER_PRIVATE_KEY=\s*#/);
    expect(env).toMatch(/TRANSPORT_KEY_DERIVATION_SECRET=\s*#/);
    expect(env).toMatch(/\/proc/);
  });
});

describe("the commands beside it", () => {
  it("run a script this repository has", () => {
    const { scripts } = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(GATE_COMMANDS).toContain("npm run gate");
    expect(scripts.gate).toContain("packages/gate/src/cli.ts");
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
