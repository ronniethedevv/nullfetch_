import { describe, expect, it } from "vitest";
import { plainError } from "../src/components/Tx.tsx";
import { isLiveHandle } from "../src/hooks/useReveal.ts";
import { rangeFrom } from "../src/hooks/useVaultReads.ts";

describe("turning an error into words", () => {
  it("says nothing was sent when the wallet was turned down", () => {
    expect(plainError(new Error("User rejected the request."))).toMatch(/Nothing was sent/);
  });

  it("names the network when the wallet is on the wrong one", () => {
    expect(plainError(new Error("chain mismatch: expected 97"))).toMatch(/BSC Testnet/);
  });

  it("points at the faucet when there is no gas", () => {
    expect(plainError(new Error("insufficient funds for gas"))).toMatch(/faucet/);
  });

  it("never returns a stack trace", () => {
    const error = new Error("Something exploded\n    at foo (bar.ts:1:1)\n    at baz (qux.ts:2:2)");
    const plain = plainError(error);
    expect(plain).toBe("Something exploded");
    expect(plain).not.toContain("at foo");
  });

  it("truncates a very long first line rather than filling the screen", () => {
    expect(plainError(new Error("y".repeat(500)))).toHaveLength(201);
  });
});

describe("deciding whether a handle can be decrypted", () => {
  it("accepts a written handle", () => {
    expect(isLiveHandle(`0x${"ab".repeat(32)}`)).toBe(true);
  });

  it("rejects the all-zero handle a contract has never written", () => {
    // Asking the relayer for one of these fails rather than returning zero, and on a fresh session
    // every handle is one.
    expect(isLiveHandle(`0x${"00".repeat(32)}`)).toBe(false);
  });

  it("rejects anything that is not a 32-byte hex string", () => {
    expect(isLiveHandle(undefined)).toBe(false);
    expect(isLiveHandle("0x1234" as `0x${string}`)).toBe(false);
  });
});

describe("enumerating ids", () => {
  it("runs from 1, because both counters are pre-incremented", () => {
    expect(rangeFrom(3n)).toEqual([1n, 2n, 3n]);
  });

  it("is empty for a count of zero or a missing read", () => {
    expect(rangeFrom(0n)).toEqual([]);
    expect(rangeFrom(undefined)).toEqual([]);
  });

  it("caps the multicall rather than building one the RPC refuses", () => {
    expect(rangeFrom(10_000n)).toHaveLength(500);
  });
});
