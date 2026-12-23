import { describe, expect, it } from "vitest";
import { readDeployment } from "../src/lib/deployment.ts";

const VAULT = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x2222222222222222222222222222222222222222";

describe("reading deployments.json", () => {
  it("reads a deployed chain", () => {
    const state = readDeployment(97, {
      "97": { name: "bnb_smart_chain_testnet", vault: VAULT, token: TOKEN, explorer: "https://testnet.bscscan.com" },
    });

    expect(state).toEqual({
      status: "ready",
      deployment: {
        chainId: 97,
        name: "bnb_smart_chain_testnet",
        vault: VAULT,
        token: TOKEN,
        explorer: "https://testnet.bscscan.com",
      },
    });
  });

  // Before the vault is deployed the file really does carry `"vault": null`. A screen that showed
  // 0x0000…0000 would look deployed, so this is its own state.
  it("calls a missing vault not deployed, not a zero address", () => {
    const state = readDeployment(97, {
      "97": { name: "bnb_smart_chain_testnet", vault: null, token: TOKEN, explorer: "https://testnet.bscscan.com" },
    });

    expect(state).toEqual({ status: "not_deployed", chainId: 97, explorer: "https://testnet.bscscan.com" });
  });

  it("calls a chain with no entry unknown", () => {
    expect(readDeployment(56, { "97": {} })).toEqual({ status: "unknown_chain", chainId: 56 });
    expect(readDeployment(97, null)).toEqual({ status: "unknown_chain", chainId: 97 });
    expect(readDeployment(97, [])).toEqual({ status: "unknown_chain", chainId: 97 });
  });

  it("keeps the underlying token when the file names one", () => {
    const state = readDeployment(97, {
      "97": { vault: VAULT, token: TOKEN, underlying: "0x3333333333333333333333333333333333333333" },
    });

    expect(state.status === "ready" && state.deployment.underlying).toBe("0x3333333333333333333333333333333333333333");
  });

  it("reads the demo seller, and leaves out one that is not complete", () => {
    const read = (demoSeller: unknown) => {
      const state = readDeployment(97, { "97": { vault: VAULT, token: TOKEN, demoSeller } });
      return state.status === "ready" ? state.deployment.demoSeller : "no deployment";
    };
    expect(read({ apiId: 10, origin: "https://seller.example" })).toEqual({
      apiId: 10,
      origin: "https://seller.example",
    });
    for (const bad of [undefined, null, "https://seller.example", {}, { apiId: 10 }, { apiId: "10", origin: "x" }]) {
      expect(read(bad)).toBeUndefined();
    }
  });

  it("reads the repository's own file without throwing", () => {
    // Today that file has no vault, so this is the not-deployed path and the app must survive it.
    expect(["ready", "not_deployed"]).toContain(readDeployment(97).status);
  });
});
