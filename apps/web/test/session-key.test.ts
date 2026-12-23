import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { HELPER_COMMANDS, clientSnippet, generateSessionKey, originOf, sessionString } from "../src/lib/session-key.ts";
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

  // The client signs for this one address and refuses any other, so a snippet without it cannot run.
  it("names the seller, by the bare origin", () => {
    const snippet = clientSnippet({ endpoint: "https://seller.example/rpc", chainId: 97, vault: VAULT });
    expect(snippet).toContain("  origin: 'https://seller.example',");
  });

  it("never pastes a non-https endpoint into code the buyer is about to run", () => {
    const snippet = clientSnippet({ endpoint: "javascript:alert(1)", chainId: 97, vault: VAULT });
    expect(snippet).not.toContain("javascript:");
    expect(snippet).toContain("https://your-seller.example");
  });
});

describe("the helper commands", () => {
  const file = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

  it("run a command that exists, and never put the session on it", () => {
    const { scripts } = JSON.parse(file("package.json")) as { scripts: Record<string, string> };
    expect(HELPER_COMMANDS).toContain("npm run helper");
    expect(scripts.helper).toContain("apps/helper/src/cli.ts");
    expect(HELPER_COMMANDS).not.toMatch(/SESSION=|--session/);
  });

  it("lead to the address the card tells people to use", () => {
    const [, port] = /DEFAULT_PORT = (\d+)/.exec(file("apps/helper/src/options.ts")) ?? [];
    expect(file("apps/web/src/screens/buyer/ApproveCard.tsx")).toContain(`http://127.0.0.1:${port}<`);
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
