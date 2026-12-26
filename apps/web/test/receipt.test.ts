import { NF_RECEIPT_TYPES, buildDomain, requestDigest, sha256, signRequestMessage } from "@nullfetch/client";
import type { Receipt } from "@nullfetch/client";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { checkReceipt } from "../src/lib/receipt.ts";

const VAULT = "0x1111111111111111111111111111111111111111" as const;
const HANDLE = `0x${"00".repeat(32)}` as const;
const app = privateKeyToAccount(`0x${"1".repeat(64)}`);
const settler = privateKeyToAccount(`0x${"2".repeat(64)}`);
const stranger = privateKeyToAccount(`0x${"3".repeat(64)}`);

const session = {
  sessionId: 7n,
  buyer: stranger.address,
  apiId: 4n,
  sessionKey: app.address,
  pricePerCall: 1_000n,
  expiresAt: 0n,
  revokedAt: 0n,
  closed: true,
  day: 0,
  setAside: HANDLE,
  spent: HANDLE,
  dailyLimit: HANDLE,
  dayCeiling: HANDLE,
};
const listing = {
  apiId: 4n,
  owner: stranger.address,
  settler: settler.address,
  pricePerCall: 9_000n,
  active: true,
  name: "Prices",
  endpoint: "https://api.example.com",
};
const known = { chainId: 97, vault: VAULT, mine: [listing], sessions: [session] };

async function receiptBy(signers: { app?: typeof app; seller?: typeof settler }, units = 3): Promise<Receipt> {
  const message = {
    origin: "https://api.example.com",
    sessionId: 7n,
    method: "GET",
    path: "/v1/price",
    contentType: "",
    bodyHash: HANDLE,
    ts: 1_800_000_000n,
    nonce: HANDLE,
  };
  const answer = { status: 200, bodySha256: await sha256(new TextEncoder().encode("{}")), servedAt: 1_800_000_001 };
  return {
    chainId: 97,
    vault: VAULT,
    request: {
      ...message,
      sessionId: "7",
      ts: "1800000000",
      signature: await signRequestMessage({ signer: signers.app ?? app, chainId: 97, vault: VAULT, message }),
    },
    answer: {
      ...answer,
      units,
      sessionTotal: "9000",
      signature: await (signers.seller ?? settler).signTypedData({
        domain: buildDomain(97, VAULT),
        types: NF_RECEIPT_TYPES,
        primaryType: "Receipt",
        message: {
          ...answer,
          request: requestDigest(97, VAULT, message),
          units: BigInt(units),
          sessionTotal: 9_000n,
          servedAt: BigInt(answer.servedAt),
        },
      }),
    },
  };
}

const check = async (receipt: unknown, chain: Partial<typeof known> = {}) =>
  checkReceipt(typeof receipt === "string" ? receipt : JSON.stringify(receipt), { ...known, ...chain });

describe("a receipt a buyer sends to a seller", () => {
  it("says which session it is for and what that call cost, at the session's own price", async () => {
    expect(await check(await receiptBy({}))).toMatchObject({ sessionId: 7n, cost: 3_000n });
    expect(await check(await receiptBy({}, 0))).toMatchObject({ cost: 0n });
  });

  it("counts for nothing unless both signatures are from who they should be", async () => {
    expect(await check(await receiptBy({ app: stranger }))).toMatchObject({
      problem: expect.stringMatching(/made up/),
    });
    expect(await check(await receiptBy({ seller: stranger }))).toMatchObject({
      problem: expect.stringMatching(/not signed by the key you settle with/),
    });
    const raised = await receiptBy({});
    raised.answer.units = 300;
    expect(await check(raised)).toHaveProperty("problem");
  });

  it("is turned away when it is for someone else, for another vault, or no receipt", async () => {
    const receipt = await receiptBy({});
    expect(await check(receipt, { mine: [] })).toEqual({ problem: "Session 7 is not with one of your APIs." });
    expect(await check(receipt, { sessions: [] })).toHaveProperty("problem");
    expect(await check({ ...receipt, chainId: 56 })).toMatchObject({ problem: expect.stringMatching(/another/) });
    expect(await check({ ...receipt, vault: settler.address })).toHaveProperty("problem");
    for (const text of ["", "hello", "{}", "null", "[]", JSON.stringify({ ...receipt, answer: {} })]) {
      expect(await check(text)).toMatchObject({ problem: expect.stringMatching(/not a receipt/) });
    }
  });
});
