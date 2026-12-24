import { describe, expect, it } from "vitest";
import { plainError } from "../src/components/Tx.tsx";
import { readContractQueryKey, readContractsQueryKey } from "wagmi/query";
import { isChainRead } from "../src/hooks/useVaultRefresh.ts";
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

  // The words are the SDK's own, from 3.9.2. A person who has just pressed Deposit saw "Encryption
  // failed" and nothing else, or an amount in base units.
  it("says what to do when a deposit stops before the wallet is asked", () => {
    const short = "Insufficient confidential balance: requested 5000000, available 0 (token: 0xbD87)";
    expect(plainError(new Error(short))).toMatch(/Convert more first.*Nothing was sent/);
    expect(plainError(new Error("Balance validation failed (token: 0xbD87)"))).toMatch(/try again.*Nothing was sent/);
    // Read off the live page on 24 December 2026, a minute and a half after pressing Deposit.
    const slow =
      "User decryption: Relayer API error [readiness_check_timed_out]: Ciphertext not ready for decryption on the gateway chain";
    expect(plainError(new Error(slow))).toMatch(
      /not made your cUSDC balance readable yet.*Try again.*Nothing was sent/,
    );
    expect(plainError(new Error("Encryption failed"))).toMatch(/Reload the page.*Nothing was sent/);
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

describe("what is read again after a transaction", () => {
  // The keys are wagmi's own, so a wagmi that files its reads elsewhere fails here and not by
  // leaving an old balance on the screen.
  it("is every read of the chain, under the names wagmi gives them", () => {
    expect(isChainRead(readContractQueryKey({ chainId: 97 }))).toBe(true);
    expect(isChainRead(readContractsQueryKey({ contracts: [] }))).toBe(true);
    expect(isChainRead(["zama.decryption", {}])).toBe(false);
  });
});
