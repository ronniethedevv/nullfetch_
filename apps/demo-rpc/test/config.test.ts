import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import type { Env } from "../src/config.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const SECRET = "a".repeat(64);

function env(overrides: Env = {}): Env {
  return {
    NF_API_ID: "3",
    NF_PUBLIC_ORIGIN: "https://demo.nullfetch.example",
    DEMO_UPSTREAM_RPC_URL: "https://upstream.example.com/rpc",
    BNB_SMART_CHAIN_TESTNET_RPC_URL: "https://bsc-testnet-rpc.publicnode.com",
    SETTLER_PRIVATE_KEY: KEY,
    TRANSPORT_KEY_DERIVATION_SECRET: SECRET,
    ...overrides,
  };
}

describe("configuration", () => {
  it("reads a complete environment", () => {
    const config = loadConfig(env());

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
      "DEMO_UPSTREAM_RPC_URL",
      "BNB_SMART_CHAIN_TESTNET_RPC_URL",
      "SETTLER_PRIVATE_KEY",
      "TRANSPORT_KEY_DERIVATION_SECRET",
    ]) {
      expect(() => loadConfig(env({ [name]: undefined })), name).toThrow(name);
    }
  });

  it("refuses an origin that is not bare, since the signature carries it exactly", () => {
    expect(() => loadConfig(env({ NF_PUBLIC_ORIGIN: "https://demo.nullfetch.example/rpc" }))).toThrow(/bare origin/);
    expect(() => loadConfig(env({ NF_PUBLIC_ORIGIN: "demo.nullfetch.example" }))).toThrow(/not a URL/);
  });

  it("refuses apiId 0, which is not an API", () => {
    expect(() => loadConfig(env({ NF_API_ID: "0" }))).toThrow(/must not be zero/);
    expect(() => loadConfig(env({ NF_API_ID: "three" }))).toThrow(/whole number/);
  });

  it("refuses a key that is not 32 bytes of hex", () => {
    expect(() => loadConfig(env({ SETTLER_PRIVATE_KEY: "0xdeadbeef" }))).toThrow(/32-byte hex/);
  });

  // Most hosts inject PORT and do not let you rename it. Without the fallback the process listens
  // on 8787 while the host routes to $PORT, and every request fails with nothing in the log.
  it("falls back to PORT when NF_PORT is not set", () => {
    expect(loadConfig(env({ PORT: "8080" })).port).toBe(8080);
  });

  it("prefers NF_PORT over an injected PORT, because one is a choice and the other is a default", () => {
    expect(loadConfig(env({ NF_PORT: "9000", PORT: "8080" })).port).toBe(9000);
  });

  it("still refuses a port that is not a number, whichever name carries it", () => {
    expect(() => loadConfig(env({ PORT: "http" }))).toThrow(/PORT must be a whole number/);
  });

  it("refuses a transport secret under 32 bytes", () => {
    expect(() => loadConfig(env({ TRANSPORT_KEY_DERIVATION_SECRET: "a".repeat(62) }))).toThrow(/at least 32 bytes/);
  });

  // The error names the setting. It must never quote the value, which would put a key in a log.
  it("never echoes a secret in an error", () => {
    const bad = `0x${"b".repeat(63)}`;
    try {
      loadConfig(env({ SETTLER_PRIVATE_KEY: bad }));
      expect.unreachable("a short key should not pass");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain(bad);
      expect(message).not.toContain("bbbb");
      expect(message).toContain("SETTLER_PRIVATE_KEY");
    }
  });

  it("takes a host's own address header, lowercased", () => {
    const config = loadConfig(env({ NF_TRUSTED_ADDRESS_HEADER: "CF-Connecting-IP", NF_TRUSTED_PROXY_HOPS: "1" }));

    expect(config.trustedHeader).toBe("cf-connecting-ip");
    expect(config.trustedHops).toBe(1);
  });
});
