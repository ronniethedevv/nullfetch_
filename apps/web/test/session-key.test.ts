import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { clientSnippet, generateSessionKey, originOf, sessionString } from "../src/lib/session-key.ts";
import { parseSessionString } from "../../../packages/client/src/session.ts";

const VAULT = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207" as const;

describe("a generated session key", () => {
  it("gives an address that matches its key", () => {
    const key = generateSessionKey();
    expect(privateKeyToAccount(key.privateKey).address).toBe(key.address);
  });

  it("is different every time", () => {
    expect(generateSessionKey().privateKey).not.toBe(generateSessionKey().privateKey);
  });
});

describe("the session string", () => {
  it("is what @nullfetch/client parses, checked against the client itself", () => {
    const key = generateSessionKey();
    const parsed = parseSessionString(sessionString(42n, key.privateKey));
    expect(parsed.sessionId).toBe(42n);
    expect(parsed.address).toBe(key.address);
  });

  it("refuses a session id the contract never issues", () => {
    expect(() => sessionString(0n, generateSessionKey().privateKey)).toThrow(RangeError);
  });

  it("refuses anything that is not a 32-byte key", () => {
    expect(() => sessionString(1n, "0xdeadbeef")).toThrow(TypeError);
  });
});

describe("the snippet", () => {
  it("passes the session through the environment, never an argument", () => {
    const snippet = clientSnippet({ endpoint: "https://seller.example/rpc", chainId: 97, vault: VAULT });
    expect(snippet).toContain("process.env.NULLFETCH_SESSION");
    expect(snippet).not.toMatch(/--session|argv/);
  });

  it("carries the chain id and the vault, which is the domain the gate verifies", () => {
    const snippet = clientSnippet({ endpoint: "https://seller.example/rpc", chainId: 97, vault: VAULT });
    expect(snippet).toContain("chainId: 97");
    expect(snippet).toContain(VAULT);
  });

  it("never pastes a non-https endpoint into code the buyer is about to run", () => {
    const snippet = clientSnippet({ endpoint: "javascript:alert(1)", chainId: 97, vault: VAULT });
    expect(snippet).not.toContain("javascript:");
    expect(snippet).toContain("https://your-seller.example");
  });
});

describe("the origin of an endpoint", () => {
  it("drops the path, because the signature carries a bare origin", () => {
    expect(originOf("https://seller.example/rpc?x=1")).toBe("https://seller.example");
  });

  it("falls back for anything that is not https", () => {
    expect(originOf("http://seller.example")).toBe("https://your-seller.example");
    expect(originOf("nonsense")).toBe("https://your-seller.example");
  });
});
