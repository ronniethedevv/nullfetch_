import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { checkRpcBody } from "../src/jsonrpc.ts";

const ENV = {
  NF_API_ID: "3",
  NF_PUBLIC_ORIGIN: "https://demo.nullfetch.example",
  DEMO_UPSTREAM_RPC_URL: "https://upstream.example.com/v2/key",
  BNB_SMART_CHAIN_TESTNET_RPC_URL: "https://bsc-testnet-rpc.publicnode.com",
  SETTLER_PRIVATE_KEY: `0x${"11".repeat(32)}`,
  TRANSPORT_KEY_DERIVATION_SECRET: "a".repeat(64),
};

// The settings every gate shares are covered in @nullfetch/gate. This is what the demo adds.
describe("configuration", () => {
  // Buyers sign `/rpc`, which is this app's own path. Added to a provider's URL it would be a
  // route the provider does not have.
  it("sends every call to the one RPC endpoint, whatever path was signed", () => {
    const config = loadConfig(ENV);

    expect(config.upstreamUrl).toBe("https://upstream.example.com/v2/key");
    expect(config.forward).toBe("fixed");
    expect(config.apiId).toBe(3n);
  });

  it("shows buyers calls it really serves", () => {
    const { about } = loadConfig(ENV);

    expect(about?.examples.length).toBeGreaterThan(0);
    for (const { body, headers, path } of about?.examples ?? []) {
      expect(path).toBe("/rpc");
      expect(headers).toEqual({ "content-type": "application/json" });
      expect(checkRpcBody(new TextEncoder().encode(JSON.stringify(body)))).toMatchObject({ ok: true });
    }
  });

  it("refuses to start without one", () => {
    expect(() => loadConfig({ ...ENV, DEMO_UPSTREAM_RPC_URL: undefined })).toThrow(/DEMO_UPSTREAM_RPC_URL/);
  });
});
