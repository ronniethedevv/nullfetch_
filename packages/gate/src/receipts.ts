import { NF_RECEIPT_TYPES, buildDomain, nonceToBytes32, requestDigest } from "@nullfetch/client";
import type { NfRequestMessage, ReceiptMessage } from "@nullfetch/client";
import type { Address, Hex, LocalAccount } from "viem";

/** How long after an answer its receipt can be had. */
export const RECEIPT_SECONDS = 600;

/** The most answers remembered at once. The oldest go first. */
const MOST_REMEMBERED = 10_000;

export interface ReceiptBookOptions {
  chainId: number;
  vault: Address;
  /** The account that settles. The vault names it on the listing, so anyone can tell whose receipt it is. */
  account: Pick<LocalAccount, "signTypedData">;
  /** Unix seconds. Injectable so tests do not depend on the clock. */
  now?: () => number;
  most?: number;
}

/** What a gate knows about an answer once the last of it has been passed on. */
export interface ServedAnswer {
  status: number;
  bodySha256: Hex;
  units: bigint;
  /** What the session has cost in all, this call included, in the token's smallest unit. */
  sessionTotal: bigint;
}

/** What is sent to an app that asks. The app has the request itself. */
export interface SignedAnswer {
  status: number;
  bodySha256: Hex;
  units: number;
  sessionTotal: string;
  servedAt: number;
  signature: Hex;
}

export interface ReceiptBook {
  note(message: NfRequestMessage, answer: ServedAnswer): void;
  /** The receipt for one request, signed when it is first asked for. */
  find(sessionId: bigint, nonce: Hex): Promise<SignedAnswer | undefined>;
}

/**
 * Remembers what was answered for a few minutes, and signs it for the app that asks.
 *
 * Asked for afterwards, and not sent with the answer, because an answer is passed on as it arrives and its hash is
 * known only at the end. Signed only when asked, so a buyer who wants none costs the seller nothing.
 *
 * Only the request's digest and the answer's hash are kept here. Nobody can ask without the request's nonce, which is
 * sixteen random bytes that only the app and this gate have seen.
 */
export function createReceiptBook(options: ReceiptBookOptions): ReceiptBook {
  const { chainId, vault, account } = options;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const most = options.most ?? MOST_REMEMBERED;
  const served = new Map<string, { message: ReceiptMessage; signature?: Promise<Hex> }>();

  return {
    note(message, { status, bodySha256, units, sessionTotal }) {
      // In the order they were served, which is the order a Map keeps.
      for (const [key, entry] of served) {
        if (served.size < most && Number(entry.message.servedAt) + RECEIPT_SECONDS > now()) break;
        served.delete(key);
      }
      served.set(keyOf(message.sessionId, message.nonce), {
        message: {
          request: requestDigest(chainId, vault, message),
          status,
          bodySha256,
          units,
          sessionTotal,
          servedAt: BigInt(now()),
        },
      });
    },
    async find(sessionId, nonce) {
      const entry = served.get(keyOf(sessionId, nonceToBytes32(nonce)));
      if (entry === undefined) return undefined;
      const { status, bodySha256, units, sessionTotal, servedAt } = entry.message;
      if (Number(servedAt) + RECEIPT_SECONDS <= now()) return undefined;
      entry.signature ??= account.signTypedData({
        domain: buildDomain(chainId, vault),
        types: NF_RECEIPT_TYPES,
        primaryType: "Receipt",
        message: entry.message,
      });
      return {
        status,
        bodySha256,
        units: Number(units),
        sessionTotal: sessionTotal.toString(10),
        servedAt: Number(servedAt),
        signature: await entry.signature,
      };
    },
  };
}

function keyOf(sessionId: bigint, nonce: Hex): string {
  return `${sessionId}:${nonce.toLowerCase()}`;
}
