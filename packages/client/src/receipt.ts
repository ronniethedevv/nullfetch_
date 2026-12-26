import { hashTypedData, recoverTypedDataAddress } from "viem";
import type { Address, Hex } from "viem";
import { hashBody } from "./canonical.ts";
import { NF_PRIMARY_TYPE, NF_REQUEST_TYPES, buildDomain, recoverRequestSigner } from "./sign.ts";
import type { NfRequestMessage, SignedNfRequest } from "./sign.ts";

/** Where a gate hands out receipts, free: this, then the session's id, a slash and the request's nonce. */
export const RECEIPT_PATH = "/nf/receipt/";

/**
 * What a seller signs about one answer, with the key it settles with.
 *
 * `request` is the digest the app signed, so a receipt can only belong to that one request. The answer is hashed with
 * SHA-256 and not Keccak, so that it can be checked with nothing but `sha256sum`.
 */
export const NF_RECEIPT_TYPES = {
  Receipt: [
    { name: "request", type: "bytes32" },
    { name: "status", type: "uint16" },
    { name: "bodySha256", type: "bytes32" },
    { name: "units", type: "uint256" },
    { name: "sessionTotal", type: "uint64" },
    { name: "servedAt", type: "uint64" },
  ],
} as const;

export interface ReceiptMessage {
  request: Hex;
  status: number;
  /** Of the answer's body as it reached the app. */
  bodySha256: Hex;
  /** What the call cost, as a multiple of the session's price. 0 when it was not charged. */
  units: bigint;
  /**
   * What the session has cost so far, this call included, by the seller's count and in the token's smallest unit.
   *
   * It is what makes a wrong count show. The app can hold it against its own, and the buyer against what the vault
   * says was taken, and the seller's signature is under it.
   */
  sessionTotal: bigint;
  /** Unix seconds, by the seller's clock, when the answer ended. */
  servedAt: bigint;
}

/** One request, and what the seller signed about its answer. All of it is text, so it can be kept in a file. */
export interface Receipt {
  chainId: number;
  vault: Address;
  request: Omit<NfRequestMessage, "sessionId" | "ts"> & {
    sessionId: string;
    ts: string;
    /** The app's own signature, from the key the buyer approved. */
    signature: Hex;
  };
  answer: {
    status: number;
    bodySha256: Hex;
    units: number;
    sessionTotal: string;
    servedAt: number;
    signature: Hex;
  };
}

/** Who stands behind a receipt. Whether they are who they should be is on chain, and for the caller to compare. */
export interface ReceiptSigners {
  /** The key that signed the request. The vault has it as the session's `sessionKey`. */
  app: Address;
  /** The key that signed the answer. The vault has it as the listing's `settler`. */
  seller: Address;
}

/** The digest an app signs for a request. */
export function requestDigest(chainId: number, vault: Address, message: NfRequestMessage): Hex {
  return hashTypedData({
    domain: buildDomain(chainId, vault),
    types: NF_REQUEST_TYPES,
    primaryType: NF_PRIMARY_TYPE,
    message,
  });
}

export async function sha256(body: Uint8Array): Promise<Hex> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", body as Uint8Array<ArrayBuffer>);
  return `0x${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Puts a request and what the seller sent about its answer together, or gives `undefined` when that is no receipt. */
export function joinReceipt(
  chainId: number,
  vault: Address,
  { message, signature }: SignedNfRequest,
  answer: unknown,
): Receipt | undefined {
  const request = { ...message, sessionId: message.sessionId.toString(10), ts: message.ts.toString(10), signature };
  return readReceipt({ chainId, vault, request, answer });
}

/**
 * A receipt from someone else, such as one read from a file, or `undefined` when it is not laid out like one.
 *
 * Only its shape is looked at here. `receiptSigners` is what says whose it is.
 */
export function readReceipt(value: unknown): Receipt | undefined {
  const parsed = asRecord(value);
  const request = asRecord(parsed.request);
  const answer = asRecord(parsed.answer);
  const { chainId, vault } = parsed;
  const { origin, sessionId, method, path, contentType, bodyHash, ts, nonce } = request;
  const { status, bodySha256, units, sessionTotal, servedAt } = answer;
  if (!isCount(chainId) || !isHex(vault, 20)) return undefined;
  if (!isText(origin) || !isText(method) || !isText(path) || !isText(contentType)) return undefined;
  if (!isDigits(sessionId) || !isDigits(ts) || !isHex(bodyHash, 32) || !isHex(nonce, 32)) return undefined;
  if (!isCount(status) || !isCount(units) || !isCount(servedAt) || !isHex(bodySha256, 32)) return undefined;
  if (!isDigits(sessionTotal)) return undefined;
  if (!isHex(request.signature, 65) || !isHex(answer.signature, 65)) return undefined;
  return {
    chainId,
    vault,
    request: { origin, sessionId, method, path, contentType, bodyHash, ts, nonce, signature: request.signature },
    answer: { status, bodySha256, units, sessionTotal, servedAt, signature: answer.signature },
  };
}

/**
 * Who signed the two halves of a receipt, or `undefined` when either signature is no signature at all.
 *
 * A changed receipt still gives an address, and it is a different one. So the answer means nothing until `app` has been
 * compared with the session's key and `seller` with the listing's settler.
 */
export async function receiptSigners(receipt: Receipt): Promise<ReceiptSigners | undefined> {
  const { chainId, vault, request, answer } = receipt;
  try {
    const { signature, sessionId, ts, ...rest } = request;
    const message: NfRequestMessage = { ...rest, sessionId: BigInt(sessionId), ts: BigInt(ts) };
    return {
      app: await recoverRequestSigner({ chainId, vault, message, signature }),
      seller: await recoverTypedDataAddress({
        domain: buildDomain(chainId, vault),
        types: NF_RECEIPT_TYPES,
        primaryType: "Receipt",
        message: {
          request: requestDigest(chainId, vault, message),
          status: answer.status,
          bodySha256: answer.bodySha256,
          units: BigInt(answer.units),
          sessionTotal: BigInt(answer.sessionTotal),
          servedAt: BigInt(answer.servedAt),
        },
        signature: answer.signature,
      }),
    };
  } catch {
    return undefined;
  }
}

/** Whether these are the bytes a receipt is for: what was asked, and what came back. */
export async function receiptMatches(
  receipt: Receipt,
  bodies: { request?: Uint8Array | undefined; answer: Uint8Array },
): Promise<boolean> {
  return (
    hashBody(bodies.request) === receipt.request.bodyHash && (await sha256(bodies.answer)) === receipt.answer.bodySha256
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isDigits(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,78}$/.test(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isHex(value: unknown, bytes: number): value is Hex {
  return typeof value === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value);
}
