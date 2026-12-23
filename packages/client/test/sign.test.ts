import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import {
  EMPTY_BODY_HASH,
  MAX_CLOCK_SKEW_SECONDS,
  MAX_REQUEST_AGE_SECONDS,
  NF_HEADERS,
  buildDomain,
  canonicalContentType,
  canonicalizeTarget,
  checkFreshness,
  createNullFetchClient,
  hashBody,
  impliedContentType,
  nonceFromBytes32,
  nonceToBytes32,
  randomNonce,
  recoverRequestSigner,
} from "../src/index.ts";
import type { NfRequestMessage } from "../src/index.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const ACCOUNT = privateKeyToAccount(KEY);
const VAULT = "0x1111111111111111111111111111111111111111" as const;
const CHAIN_ID = 97;
const SESSION = `7:${KEY}`;
const NONCE = "0x0102030405060708090a0b0c0d0e0f10" as Hex;

function client(overrides: Partial<Parameters<typeof createNullFetchClient>[0]> = {}) {
  return createNullFetchClient({
    session: SESSION,
    origin: "https://api.example.com",
    chainId: CHAIN_ID,
    vault: VAULT,
    now: () => 1_700_000_000,
    nonce: () => NONCE,
    fetch: async () => new Response("{}", { status: 200 }),
    ...overrides,
  });
}

describe("the signed message", () => {
  it("round trips to the session key's address", async () => {
    const signed = await client().sign("https://api.example.com/v1/call?a=1", { method: "POST", body: "{}" });

    const signer = await recoverRequestSigner({
      chainId: CHAIN_ID,
      vault: VAULT,
      message: signed.message,
      signature: signed.signature,
    });

    expect(signer).toBe(ACCOUNT.address);
  });

  it("carries exactly what NF-REQ-1 says it carries", async () => {
    const signed = await client().sign("https://API.Example.com:443/v1/call?b=2&a=1", {
      method: "post",
      headers: { "Content-Type": "Application/JSON; charset=utf-8" },
      body: '{"jsonrpc":"2.0"}',
    });

    expect(signed.message).toMatchObject({
      origin: "https://api.example.com",
      sessionId: 7n,
      method: "POST",
      // Query order is preserved, because the gate compares the raw target against this.
      path: "/v1/call?b=2&a=1",
      contentType: "application/json; charset=utf-8",
      ts: 1_700_000_000n,
    });
    expect(signed.message.bodyHash).toBe(hashBody('{"jsonrpc":"2.0"}'));
    expect(signed.message.nonce).toBe(nonceToBytes32(NONCE));
  });

  // Each field is in the message to close a specific hole, so each one has to change the
  // signature. A field that does not is a field an attacker can set freely.
  const tamperings: ReadonlyArray<[string, (message: NfRequestMessage) => NfRequestMessage]> = [
    ["origin", (m) => ({ ...m, origin: "https://www.example.com" })],
    ["sessionId", (m) => ({ ...m, sessionId: m.sessionId + 1n })],
    ["method", (m) => ({ ...m, method: "GET" })],
    ["path", (m) => ({ ...m, path: "/v1/other" })],
    ["contentType", (m) => ({ ...m, contentType: "text/plain" })],
    ["bodyHash", (m) => ({ ...m, bodyHash: EMPTY_BODY_HASH })],
    ["ts", (m) => ({ ...m, ts: m.ts + 1n })],
    ["nonce", (m) => ({ ...m, nonce: nonceToBytes32("0xffffffffffffffffffffffffffffffff") })],
  ];

  for (const [field, tamper] of tamperings) {
    it(`does not verify once ${field} is changed`, async () => {
      const signed = await client().sign("https://api.example.com/v1/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });

      const signer = await recoverRequestSigner({
        chainId: CHAIN_ID,
        vault: VAULT,
        message: tamper(signed.message),
        signature: signed.signature,
      });

      expect(signer).not.toBe(ACCOUNT.address);
    });
  }

  it("is bound to the chain and the vault", async () => {
    const signed = await client().sign("https://api.example.com/v1/call");

    const otherChain = await recoverRequestSigner({
      chainId: 56,
      vault: VAULT,
      message: signed.message,
      signature: signed.signature,
    });
    const otherVault = await recoverRequestSigner({
      chainId: CHAIN_ID,
      vault: "0x2222222222222222222222222222222222222222",
      message: signed.message,
      signature: signed.signature,
    });

    expect(otherChain).not.toBe(ACCOUNT.address);
    expect(otherVault).not.toBe(ACCOUNT.address);
  });

  it("names the vault as the verifying contract", () => {
    expect(buildDomain(CHAIN_ID, VAULT)).toEqual({
      name: "NullFetch",
      version: "1",
      chainId: 97,
      verifyingContract: VAULT,
    });
  });

  it("refuses a chain id that is not a positive integer", () => {
    expect(() => buildDomain(0, VAULT)).toThrow(/positive integer/);
    expect(() => buildDomain(1.5, VAULT)).toThrow(/positive integer/);
  });
});

describe("nonces", () => {
  it("are 16 bytes in the header and left-padded in the message", () => {
    const padded = nonceToBytes32(NONCE);
    expect(padded).toBe("0x000000000000000000000000000000000102030405060708090a0b0c0d0e0f10");
    expect(nonceFromBytes32(padded)).toBe(NONCE);
  });

  it("are random and the right length", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 64; i += 1) {
      const nonce = randomNonce();
      expect(nonce).toMatch(/^0x[0-9a-f]{32}$/);
      seen.add(nonce);
    }
    expect(seen.size).toBe(64);
  });

  it("refuse a value that is not 16 bytes", () => {
    expect(() => nonceToBytes32("0x01" as Hex)).toThrow(/16 bytes/);
  });

  it("report a bytes32 that was not left-padded, rather than truncating it", () => {
    expect(nonceFromBytes32("0xff00000000000000000000000000000000000000000000000000000000000000")).toBeNull();
    expect(nonceFromBytes32("0x1234" as Hex)).toBeNull();
  });
});

describe("freshness", () => {
  const now = 1_700_000_000n;

  it("accepts a request inside the window", () => {
    expect(checkFreshness(now, now)).toBe("fresh");
    expect(checkFreshness(now + BigInt(MAX_CLOCK_SKEW_SECONDS), now)).toBe("fresh");
    expect(checkFreshness(now - BigInt(MAX_REQUEST_AGE_SECONDS), now)).toBe("fresh");
  });

  it("rejects a timestamp in the future, which has no legitimate cause", () => {
    expect(checkFreshness(now + BigInt(MAX_CLOCK_SKEW_SECONDS) + 1n, now)).toBe("future");
  });

  it("rejects a timestamp past the window", () => {
    expect(checkFreshness(now - BigInt(MAX_REQUEST_AGE_SECONDS) - 1n, now)).toBe("stale");
  });
});

describe("canonical targets", () => {
  it("drops a default port and keeps one that is not", () => {
    expect(canonicalizeTarget("https://api.example.com:443/x").origin).toBe("https://api.example.com");
    expect(canonicalizeTarget("https://api.example.com:8443/x").origin).toBe("https://api.example.com:8443");
  });

  it("keeps the path and query as WHATWG parsing leaves them, and drops the fragment", () => {
    expect(canonicalizeTarget("https://api.example.com").path).toBe("/");
    expect(canonicalizeTarget("https://api.example.com/a%2Fb?q=%20").path).toBe("/a%2Fb?q=%20");
    expect(canonicalizeTarget("https://api.example.com/x#frag").path).toBe("/x");
    expect(canonicalizeTarget("https://api.example.com/a/../b").path).toBe("/b");
  });

  it("uppercases the method", () => {
    expect(canonicalizeTarget("https://api.example.com", "post").method).toBe("POST");
  });

  it("refuses anything but http and https", () => {
    expect(() => canonicalizeTarget("ftp://api.example.com")).toThrow(/http and https/);
    expect(() => canonicalizeTarget("not a url")).toThrow(/could not be parsed/);
  });

  it("refuses plain http except on a loopback host", () => {
    expect(() => canonicalizeTarget("http://api.example.com")).toThrow(/in the clear/);
    expect(canonicalizeTarget("http://localhost:3000/x").origin).toBe("http://localhost:3000");
    expect(canonicalizeTarget("http://127.0.0.1:3000/x").origin).toBe("http://127.0.0.1:3000");
    expect(canonicalizeTarget("http://gate.localhost/x").origin).toBe("http://gate.localhost");
  });

  it("refuses a method that is not letters", () => {
    expect(() => canonicalizeTarget("https://api.example.com", "GET ")).toThrow(/letters only/);
  });
});

describe("body hashing", () => {
  it("treats every empty form as the empty string", () => {
    expect(hashBody(undefined)).toBe(EMPTY_BODY_HASH);
    expect(hashBody(null)).toBe(EMPTY_BODY_HASH);
    expect(hashBody("")).toBe(EMPTY_BODY_HASH);
    expect(hashBody(new Uint8Array(0))).toBe(EMPTY_BODY_HASH);
  });

  it("hashes a string and its bytes the same way", () => {
    expect(hashBody("hello")).toBe(hashBody(new TextEncoder().encode("hello")));
  });

  it("hashes a view over part of a buffer, not the whole buffer", () => {
    const buffer = new Uint8Array([0, 0, 104, 105, 0]).buffer;
    expect(hashBody(new Uint8Array(buffer, 2, 2))).toBe(hashBody("hi"));
  });

  it("refuses a body it cannot hash and still send", () => {
    expect(() => hashBody({ jsonrpc: "2.0" } as never)).toThrow(/cannot be hashed/);
  });
});

describe("content type", () => {
  it("is lowercased, or empty when absent", () => {
    expect(canonicalContentType({ "Content-Type": " Application/JSON " })).toBe("application/json");
    expect(canonicalContentType({})).toBe("");
    expect(canonicalContentType(undefined)).toBe("");
  });

  // `fetch` fills this header in from the body type, and it does so after signing. Left to the
  // runtime, every string-bodied request would travel with a content type the signature did not
  // cover and be refused as a bad signature. The gate's end-to-end tests caught exactly that.
  it("is set by the client for a body that would otherwise get one from the runtime", async () => {
    const signed = await client().sign("https://api.example.com/rpc", { method: "POST", body: "hi" });
    const fromRuntime = new Request("https://api.example.com/rpc", { method: "POST", body: "hi" });

    expect(signed.headers["content-type"]).toBe(fromRuntime.headers.get("content-type"));
    expect(signed.message.contentType).toBe("text/plain;charset=utf-8");
  });

  it("is left alone when the caller set one", async () => {
    const signed = await client().sign("https://api.example.com/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(signed.headers["content-type"]).toBe("application/json");
  });

  it("is not invented for raw bytes, which no runtime labels", async () => {
    const signed = await client().sign("https://api.example.com/rpc", {
      method: "POST",
      body: new Uint8Array([1, 2, 3]),
    });

    expect(signed.headers["content-type"]).toBeUndefined();
    expect(signed.message.contentType).toBe("");
  });

  it("matches what the runtime would add", () => {
    expect(impliedContentType("hi")).toBe("text/plain;charset=UTF-8");
    expect(impliedContentType("")).toBeUndefined();
    expect(impliedContentType(new Uint8Array([1]))).toBeUndefined();
    expect(impliedContentType(undefined)).toBeUndefined();
  });
});

describe("the headers the client sets", () => {
  it("are the four NF-REQ-1 headers plus identity encoding", async () => {
    const signed = await client().sign("https://api.example.com/v1/call");

    expect(signed.headers[NF_HEADERS.session]).toBe("7");
    expect(signed.headers[NF_HEADERS.ts]).toBe("1700000000");
    expect(signed.headers[NF_HEADERS.nonce]).toBe(NONCE);
    expect(signed.headers[NF_HEADERS.sig]).toBe(signed.signature);
    expect(signed.headers["accept-encoding"]).toBe("identity");
  });

  it("refuse a caller that sets them itself", async () => {
    await expect(
      client().sign("https://api.example.com/v1/call", { headers: { "x-nf-sig": "0xdead" } }),
    ).rejects.toThrow(/set by the client/);
  });
});
