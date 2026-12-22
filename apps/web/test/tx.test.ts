import { describe, expect, it } from "vitest";
import { plainError } from "../src/components/Tx.tsx";
import { isLiveHandle, revealedValues } from "../src/hooks/useReveal.ts";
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

describe("what a handle is worth once the relayer has answered", () => {
  const ZERO = `0x${"00".repeat(32)}` as const;
  const LIVE = `0x${"ab".repeat(32)}` as const;

  // The bug this covers: a wallet with no balance pressed Show, signed the permit, and the card
  // read "not readable by this account" about its own empty balance. An unwritten row is a known
  // zero, and it is left out of the decrypt list precisely because the relayer cannot read it.
  it("reads a row the vault never wrote as zero, not as refused", () => {
    expect(revealedValues([ZERO], {})).toEqual({ [ZERO]: 0n });
  });

  it("still reads an unwritten row as zero before any permit exists", () => {
    expect(revealedValues([ZERO], undefined)).toEqual({ [ZERO]: 0n });
  });

  it("takes a written row from the relayer and leaves the rest alone", () => {
    expect(revealedValues([ZERO, LIVE], { [LIVE]: 42n })).toEqual({ [ZERO]: 0n, [LIVE]: 42n });
  });

  // A live handle the relayer said nothing about is genuinely unknown, and must not become zero:
  // showing 0 for a balance that could not be read would be the opposite mistake.
  it("leaves a written row the relayer did not answer for out of the result", () => {
    expect(revealedValues([LIVE], {})).toEqual({});
  });

  it("ignores a value that came back as something other than a number", () => {
    expect(revealedValues([LIVE], { [LIVE]: "nope" })).toEqual({});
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
