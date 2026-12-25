import { padHex, recoverTypedDataAddress } from "viem";
import type { Address, Hex, TypedDataDomain } from "viem";
import { NullFetchClientError } from "./errors.ts";

/** The four headers NF-REQ-1 puts on every request. */
export const NF_HEADERS = {
  session: "x-nf-session",
  ts: "x-nf-ts",
  nonce: "x-nf-nonce",
  sig: "x-nf-sig",
} as const;

/**
 * On every answer a gate passes on from the API: what the call cost, as a multiple of the listing's
 * price, and 0 when it was not charged. A refusal by the gate does not carry it, which is how to tell
 * the gate's 404 from the API's.
 */
export const CHARGED_HEADER = "x-nf-charged";

/** Seconds a request may be dated into the future. There is no legitimate reason for any. */
export const MAX_CLOCK_SKEW_SECONDS = 5;
/** Seconds a request stays valid. The nonce window must be longer than this. */
export const MAX_REQUEST_AGE_SECONDS = 60;

/**
 * The signed message.
 *
 * EIP-712 rather than `personal_sign`, because one of the two key modes is the app's own address,
 * which may be a wallet used for ordinary on-chain activity. Every field here is predictable to an
 * attacker, so with `personal_sign` any website could ask that wallet to sign a block of text the
 * user cannot read as a payment and spend the whole remaining set-aside. The domain separator ties
 * a signature to this protocol and this vault, and wallets render the fields.
 */
export const NF_REQUEST_TYPES = {
  Request: [
    { name: "origin", type: "string" },
    { name: "sessionId", type: "uint256" },
    { name: "method", type: "string" },
    { name: "path", type: "string" },
    { name: "contentType", type: "string" },
    { name: "bodyHash", type: "bytes32" },
    { name: "ts", type: "uint64" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The EIP-712 primary type, named once so the client and the gate cannot drift apart. */
export const NF_PRIMARY_TYPE = "Request" as const;

export interface NfRequestMessage {
  origin: string;
  sessionId: bigint;
  method: string;
  path: string;
  contentType: string;
  bodyHash: Hex;
  ts: bigint;
  nonce: Hex;
}

export interface SignedNfRequest {
  message: NfRequestMessage;
  signature: Hex;
}

/** Anything that can sign EIP-712 typed data: a viem account, or a wallet client bound to one. */
export interface TypedDataSigner {
  signTypedData(parameters: {
    domain: TypedDataDomain;
    types: typeof NF_REQUEST_TYPES;
    primaryType: typeof NF_PRIMARY_TYPE;
    message: NfRequestMessage;
  }): Promise<Hex>;
}

/**
 * The domain separator.
 *
 * `verifyingContract` is the vault rather than the seller's gate: the vault is what holds the
 * money, it is the same address for every seller, and a gate has no on-chain identity to bind to.
 */
export function buildDomain(chainId: number, vault: Address): TypedDataDomain {
  if (!Number.isInteger(chainId) || chainId <= 0) {
    throw new NullFetchClientError("bad_url", "chainId must be a positive integer.");
  }
  return { name: "NullFetch", version: "1", chainId, verifyingContract: vault };
}

/** 16 random bytes, as the header carries them. */
export function randomNonce(): Hex {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let hex = "0x";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex as Hex;
}

/**
 * The 16-byte header nonce as the `bytes32` that is signed.
 *
 * Left-padded, so the signed value and the header are one unambiguous mapping in each direction.
 */
export function nonceToBytes32(nonce: Hex): Hex {
  if (!/^0x[0-9a-fA-F]{32}$/.test(nonce)) {
    throw new NullFetchClientError("bad_url", "A nonce must be 16 bytes of hex.");
  }
  return padHex(nonce.toLowerCase() as Hex, { size: 32, dir: "left" });
}

/** The header nonce that a signed `bytes32` came from, or null if it was not left-padded. */
export function nonceFromBytes32(padded: Hex): Hex | null {
  if (!/^0x[0-9a-fA-F]{64}$/.test(padded)) return null;
  const body = padded.toLowerCase().slice(2);
  if (body.slice(0, 32) !== "0".repeat(32)) return null;
  return `0x${body.slice(32)}` as Hex;
}

/** Recovers the address that signed a request. The gate compares it to the session key. */
export async function recoverRequestSigner(parameters: {
  chainId: number;
  vault: Address;
  message: NfRequestMessage;
  signature: Hex;
}): Promise<Address> {
  return recoverTypedDataAddress({
    domain: buildDomain(parameters.chainId, parameters.vault),
    types: NF_REQUEST_TYPES,
    primaryType: NF_PRIMARY_TYPE,
    message: parameters.message,
    signature: parameters.signature,
  });
}

/** Signs a request message with a session key. */
export async function signRequestMessage(parameters: {
  signer: TypedDataSigner;
  chainId: number;
  vault: Address;
  message: NfRequestMessage;
}): Promise<Hex> {
  return parameters.signer.signTypedData({
    domain: buildDomain(parameters.chainId, parameters.vault),
    types: NF_REQUEST_TYPES,
    primaryType: NF_PRIMARY_TYPE,
    message: parameters.message,
  });
}

/**
 * Whether a timestamp is inside the window, given the current time.
 *
 * Returned as a reason rather than a boolean so the gate can answer 401 with the right code
 * without re-deriving why.
 */
export function checkFreshness(ts: bigint, nowSeconds: bigint): "fresh" | "future" | "stale" {
  if (ts > nowSeconds + BigInt(MAX_CLOCK_SKEW_SECONDS)) return "future";
  if (nowSeconds - ts > BigInt(MAX_REQUEST_AGE_SECONDS)) return "stale";
  return "fresh";
}
