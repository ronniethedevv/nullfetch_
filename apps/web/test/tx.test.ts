import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FREE_TEST_BNB, LOW_TEST_BNB, isLow } from "../src/components/TestBnb.tsx";
import { TxState, plainError } from "../src/components/Tx.tsx";
import { connectProblem } from "../src/components/Wallet.tsx";
import { Refused } from "../src/lib/send.ts";
import { readContractQueryKey, readContractsQueryKey } from "wagmi/query";
import { isChainRead } from "../src/hooks/useVaultRefresh.ts";
import { idsUpTo } from "../src/hooks/useVaultReads.ts";

describe("turning an error into words", () => {
  it("says it was not sent when the wallet was turned down", () => {
    expect(plainError(new Error("User rejected the request."))).toMatch(/not sent/);
  });

  it("names the network when the wallet is on the wrong one", () => {
    expect(plainError(new Error("chain mismatch: expected 97"))).toMatch(/BSC Testnet/);
  });

  it("says how to give the page an account it was not given", () => {
    const refused = "The requested method and/or account has not been authorized by the user.";
    expect(plainError(new Error(refused))).toMatch(/Disconnect, connect again.*Nothing was sent/);
  });

  it("says where to get test BNB when there is none for the fee", () => {
    const error = new Error("insufficient funds for gas * price + value");
    const html = renderToStaticMarkup(
      createElement(TxState, { explorer: "https://scan.example", pending: false, error }),
    );
    expect(html).toMatch(/not have enough test BNB.*nothing was sent/);
    expect(html).toContain(`href="${FREE_TEST_BNB}"`);
    const other = { explorer: "https://scan.example", pending: false, error: new Error("chain mismatch") };
    expect(renderToStaticMarkup(createElement(TxState, other))).not.toContain(FREE_TEST_BNB);
  });

  it("warns a wallet before its first transaction only when it cannot pay for one", () => {
    expect([0n, LOW_TEST_BNB - 1n].map(isLow)).toEqual([true, true]);
    // Not known is not none.
    expect([undefined, LOW_TEST_BNB].map(isLow)).toEqual([false, false]);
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

  // Each of these was on the live page on 25 December 2026, word for word, in place of an explanation.
  it("explains what the libraries say about the network, the balance and an outage", () => {
    const wallet =
      "The current chain of the wallet (id: 1) does not match the target chain for the transaction (id: 97 – BNB Smart Chain Testnet).";
    const sdk =
      'Operation "shield" requires signer and provider to be on the same chain, but signer is on chain 1 and provider is on chain 97.';
    for (const text of [wallet, sdk]) expect(plainError(new Error(text)), text).toMatch(/wrong network.*Switch it/);
    const short = "Insufficient ERC-20 balance: requested 99999999000000, available 393914000 (token: 0xF468)";
    expect(plainError(new Error(short))).toMatch(/hold that much test USDC/);
    const down = plainError(new Error("Fetch https://relayer.testnet.zama.org/v2/keyurl failed!"));
    expect(down).toMatch(/could not be reached/);
    expect(down).not.toMatch(/http/);
  });

  it("passes on what was already written for the person", () => {
    expect(plainError(new Refused("The seller has paused this listing."))).toBe("The seller has paused this listing.");
  });

  it("says why a wallet did not connect", () => {
    const missing = Object.assign(new Error("Provider not found."), { name: "ProviderNotFoundError" });
    expect(connectProblem(missing)).toMatch(/no wallet in this browser.*On a phone/);
    expect(connectProblem(new Error("Request of type 'wallet_requestPermissions' already pending"))).toMatch(/already/);
    expect(connectProblem(new Error("User rejected the request."))).toMatch(/turned the connection down/);
    expect(connectProblem(new Error("boom"))).toMatch(/try again/);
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
    expect(idsUpTo(3n, "oldest")).toEqual([1n, 2n, 3n]);
  });

  it("is empty for a count of zero or a missing read", () => {
    expect(idsUpTo(0n, "oldest")).toEqual([]);
    expect(idsUpTo(undefined, "newest")).toEqual([]);
  });

  // Money behind a session that is not on the page cannot be taken back from it.
  it("stops somewhere, and then keeps the newest sessions", () => {
    const ids = idsUpTo(10_000n, "newest");
    expect(ids).toHaveLength(2_000);
    expect(ids[0]).toBe(8_001n);
    expect(ids.at(-1)).toBe(10_000n);
  });

  // Anyone can register any number of listings. They must not push a provider off the page.
  it("keeps the oldest listings", () => {
    const ids = idsUpTo(10_000n, "oldest");
    expect(ids).toHaveLength(2_000);
    expect(ids[0]).toBe(1n);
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
