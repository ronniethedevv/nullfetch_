import { readReceipt, receiptSigners } from "@nullfetch/client";
import type { Receipt } from "@nullfetch/client";
import type { Address } from "viem";
import type { Api, Session } from "./vault.ts";

/** What a seller needs to know about a receipt before paying anything back for it. */
export interface CheckedReceipt {
  receipt: Receipt;
  sessionId: bigint;
  /** What that call cost, in token base units. */
  cost: bigint;
}

/** What is wrong with a receipt, in words for the seller it was given to. */
export type ReceiptProblem = { problem: string };

/**
 * Checks a receipt a buyer sent to a seller, against what the chain says.
 *
 * It came from someone who wants money, so nothing on it counts until both signatures lead where they should: the
 * request's to the key that session was opened for, and the answer's to the key this seller settles with.
 *
 * @param mine  The seller's own listings.
 */
export async function checkReceipt(
  text: string,
  known: {
    chainId: number;
    vault: Address;
    mine: readonly (Api & { apiId: bigint })[];
    sessions: readonly (Session & { sessionId: bigint })[];
  },
): Promise<CheckedReceipt | ReceiptProblem> {
  let receipt: Receipt | undefined;
  try {
    receipt = readReceipt(JSON.parse(text));
  } catch {
    // Not JSON, so not a receipt.
  }
  if (receipt === undefined) return { problem: "That is not a receipt. Paste the whole of the file." };
  const { request, answer } = receipt;
  if (receipt.chainId !== known.chainId || receipt.vault.toLowerCase() !== known.vault.toLowerCase()) {
    return { problem: "That receipt is from another NullFetch vault than this one." };
  }
  const sessionId = BigInt(request.sessionId);
  const session = known.sessions.find((candidate) => candidate.sessionId === sessionId);
  const api = known.mine.find((candidate) => candidate.apiId === session?.apiId);
  if (session === undefined || api === undefined) {
    return { problem: `Session ${sessionId} is not with one of your APIs.` };
  }
  const signers = await receiptSigners(receipt);
  if (signers?.app !== session.sessionKey) {
    return { problem: "The request on it was not signed by the app in that session, so it may have been made up." };
  }
  if (signers.seller !== api.settler) {
    return { problem: "It was not signed by the key you settle with now. Yours only if you have changed that key." };
  }
  return { receipt, sessionId, cost: session.pricePerCall * BigInt(answer.units) };
}
