import { describe, expect, it } from "vitest";
import { loadGateConfig } from "../src/config.ts";
import type { Env } from "../src/config.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const SECRET = "a".repeat(64);

function env(overrides: Env = {}): Env {
  return {
    NF_API_ID: "3",
    NF_PUBLIC_ORIGIN: "https://demo.nullfetch.example",
    NF_UPSTREAM_URL: "http://127.0.0.1:3000",
    NF_ROUTES: "GET /v1/*, POST /v1/search",
    BNB_SMART_CHAIN_TESTNET_RPC_URL: "https://bsc-testnet-rpc.publicnode.com",
    SETTLER_PRIVATE_KEY: KEY,
    TRANSPORT_KEY_DERIVATION_SECRET: SECRET,
    ...overrides,
  };
}

describe("configuration", () => {
  it("reads a complete environment", () => {
    const config = loadGateConfig(env());

    expect(config.apiId).toBe(3n);
    expect(config.chainId).toBe(97);
    expect(config.port).toBe(8787);
    expect(config.host).toBe("127.0.0.1");
    expect(config.trustedHops).toBe(0);
    expect(config.trustedHeader).toBe(undefined);
  });

  // Every missing setting is a startup failure. A seller that started without one would either
  // serve nothing, which looks like an outage with no cause, or serve without metering.
  it("refuses to start on a missing setting", () => {
    for (const name of [
      "NF_API_ID",
      "NF_PUBLIC_ORIGIN",
      "NF_UPSTREAM_URL",
      "NF_ROUTES",
      "BNB_SMART_CHAIN_TESTNET_RPC_URL",
      "SETTLER_PRIVATE_KEY",
      "TRANSPORT_KEY_DERIVATION_SECRET",
    ]) {
      expect(() => loadGateConfig(env({ [name]: undefined })), name).toThrow(name);
    }
  });

  it("refuses an origin that is not bare, since the signature carries it exactly", () => {
    expect(() => loadGateConfig(env({ NF_PUBLIC_ORIGIN: "https://demo.nullfetch.example/rpc" }))).toThrow(
      /bare origin/,
    );
    expect(() => loadGateConfig(env({ NF_PUBLIC_ORIGIN: "demo.nullfetch.example" }))).toThrow(/not a URL/);
  });

  it("refuses apiId 0, which is not an API", () => {
    expect(() => loadGateConfig(env({ NF_API_ID: "0" }))).toThrow(/must not be zero/);
    expect(() => loadGateConfig(env({ NF_API_ID: "three" }))).toThrow(/whole number/);
  });

  it("refuses a key that is not 32 bytes of hex", () => {
    expect(() => loadGateConfig(env({ SETTLER_PRIVATE_KEY: "0xdeadbeef" }))).toThrow(/32-byte hex/);
  });

  // Most hosts inject PORT and do not let you rename it. Without the fallback the process listens
  // on 8787 while the host routes to $PORT, and every request fails with nothing in the log.
  it("falls back to PORT when NF_PORT is not set", () => {
    expect(loadGateConfig(env({ PORT: "8080" })).port).toBe(8080);
  });

  it("prefers NF_PORT over an injected PORT, because one is a choice and the other is a default", () => {
    expect(loadGateConfig(env({ NF_PORT: "9000", PORT: "8080" })).port).toBe(9000);
  });

  it("still refuses a port that is not a number, whichever name carries it", () => {
    expect(() => loadGateConfig(env({ PORT: "http" }))).toThrow(/PORT must be a whole number/);
  });

  it("refuses a transport secret under 32 bytes", () => {
    expect(() => loadGateConfig(env({ TRANSPORT_KEY_DERIVATION_SECRET: "a".repeat(62) }))).toThrow(/at least 32 bytes/);
  });

  // The error names the setting. It must never quote the value, which would put a key in a log.
  it("never echoes a secret in an error", () => {
    const bad = `0x${"b".repeat(63)}`;
    try {
      loadGateConfig(env({ SETTLER_PRIVATE_KEY: bad }));
      expect.unreachable("a short key should not pass");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain(bad);
      expect(message).not.toContain("bbbb");
      expect(message).toContain("SETTLER_PRIVATE_KEY");
    }
  });

  it("takes a host's own address header, lowercased", () => {
    const config = loadGateConfig(env({ NF_TRUSTED_ADDRESS_HEADER: "CF-Connecting-IP", NF_TRUSTED_PROXY_HOPS: "1" }));

    expect(config.trustedHeader).toBe("cf-connecting-ip");
    expect(config.trustedHops).toBe(1);
  });
});

describe("the API behind the gate", () => {
  it("reads its address, its routes and the seller's own key", () => {
    const config = loadGateConfig(
      env({ NF_UPSTREAM_HEADERS: '{"x-api-key":"seller-key"}', NF_MAX_BODY_BYTES: "5000000" }),
    );

    expect(config.upstreamUrl).toBe("http://127.0.0.1:3000");
    expect(config.routes).toEqual(["GET /v1/*", "POST /v1/search"]);
    expect(config.upstreamHeaders).toEqual({ "x-api-key": "seller-key" });
    expect(config.maxBodyBytes).toBe(5_000_000);
    expect(loadGateConfig(env()).upstreamHeaders).toEqual({});
  });

  // Whatever the seller's key can reach would otherwise be on sale, admin routes included.
  it("will not sell every route unless it is told to", () => {
    expect(() => loadGateConfig(env({ NF_ROUTES: "" }))).toThrow(/List what buyers may call/);
    expect(loadGateConfig(env({ NF_ROUTES: "* /*" })).routes).toEqual(["* /*"]);
  });

  it("reports a bad route or address at once, not after reading the chain", () => {
    expect(() => loadGateConfig(env({ NF_ROUTES: "/v1/*" }))).toThrow(/is not a route/);
    expect(() => loadGateConfig(env({ NF_UPSTREAM_URL: "https://demo.nullfetch.example" }))).toThrow(/call itself/);
  });

  it("keeps the choices that cost buyers money or tell the API about them off until asked", () => {
    const plain = loadGateConfig(env());
    expect(plain.chargeErrors).toBe(false);
    expect(plain.identifyBuyer).toBe(false);
    expect(plain.rewriteLinks).toBe(true);
    expect(plain.docsUrl).toBeUndefined();

    const chosen = loadGateConfig(
      env({
        NF_CHARGE_ERRORS: "true",
        NF_IDENTIFY_BUYER: " True ",
        NF_REWRITE_LINKS: "false",
        NF_DOCS_URL: "https://docs.example.com/start",
      }),
    );
    expect(chosen.chargeErrors).toBe(true);
    expect(chosen.identifyBuyer).toBe(true);
    expect(chosen.rewriteLinks).toBe(false);
    expect(chosen.docsUrl).toBe("https://docs.example.com/start");
  });

  // A payment sent to a mistyped address cannot be had back.
  it("takes x402 payments only when told to, and refuses an address with a typo", () => {
    const payTo = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
    expect(loadGateConfig(env({ NF_X402_MIN: "10000" })).x402).toBeUndefined();
    expect(loadGateConfig(env({ NF_X402: "true" })).x402).toEqual({ minimum: 0n });
    expect(loadGateConfig(env({ NF_X402: "true", NF_X402_MIN: "10000", NF_X402_PAY_TO: payTo })).x402).toEqual({
      minimum: 10_000n,
      payTo,
    });
    for (const wrong of [payTo.replace("F468", "f468"), payTo.slice(0, -1), `0x${"0".repeat(40)}`]) {
      expect(() => loadGateConfig(env({ NF_X402: "true", NF_X402_PAY_TO: wrong })), wrong).toThrow(/NF_X402_PAY_TO/);
    }
  });

  it("refuses a yes or no that is neither, rather than guessing which way it was meant", () => {
    for (const name of ["NF_CHARGE_ERRORS", "NF_IDENTIFY_BUYER", "NF_REWRITE_LINKS", "NF_X402"]) {
      for (const value of ["no", "0", "yes", "off"]) {
        expect(() => loadGateConfig(env({ [name]: value })), `${name}=${value}`).toThrow(/must be true or false/);
      }
    }
  });

  it("reads what the seller says about the API, and holds it to the route list", () => {
    const about = (request: string) => JSON.stringify({ examples: [{ description: "Search.", request }] });
    expect(loadGateConfig(env()).about).toBeUndefined();
    expect(loadGateConfig(env({ NF_DESCRIPTION: ` ${about("POST /v1/search")} ` })).about?.examples).toHaveLength(1);
    expect(() => loadGateConfig(env({ NF_DESCRIPTION: about("POST /admin") }))).toThrow(
      /NF_DESCRIPTION, example 1: POST \/admin is not on the route list/,
    );
  });

  it("reads a price beside a route", () => {
    const config = loadGateConfig(env({ NF_ROUTES: "GET /v1/*, POST /v1/search x5" }));
    expect(config.routes).toEqual(["GET /v1/*", "POST /v1/search x5"]);
    expect(() => loadGateConfig(env({ NF_ROUTES: "GET /v1/* x0" }))).toThrow(/would be free/);
  });

  it("never echoes the seller's key when the headers cannot be read", () => {
    for (const bad of [
      "sk-secret-value",
      '{"x-api-key": sk-secret-value}',
      '["sk-secret-value"]',
      '{"k":["sk-secret-value"]}',
    ]) {
      try {
        loadGateConfig(env({ NF_UPSTREAM_HEADERS: bad }));
        expect.unreachable(`${bad} should not pass`);
      } catch (error) {
        expect((error as Error).message).toContain("NF_UPSTREAM_HEADERS");
        expect((error as Error).message).not.toContain("secret");
      }
    }
  });
});
