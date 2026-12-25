import {
  MAX_REQUEST_AGE_SECONDS,
  NF_HEADERS,
  canonicalContentType,
  canonicalizeTarget,
  checkFreshness,
  hashBody,
  nonceToBytes32,
  recoverRequestSigner,
} from "@nullfetch/client";
import type { CanonicalTarget, NfRequestMessage } from "@nullfetch/client";
import type { Address, Hex } from "viem";
import { GateRejection } from "./errors.ts";
import type { NonceSet } from "./nonces.ts";
import { blockReason } from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";

/** A request as the gate received it, before anything was parsed or normalised. */
export interface IncomingRequest {
  method: string;
  /** The raw request target exactly as it arrived, for example `/rpc?x=1`. */
  target: string;
  headers: Headers;
  /** The raw body bytes. A parsed body cannot be hashed back to what was signed. */
  body: Uint8Array | undefined;
}

export interface VerifyOptions {
  chainId: number;
  vault: Address;
  /** The gate's own public origin, lowercase, with a non-default port. */
  publicOrigin: string;
  lookup: (sessionId: bigint) => SessionRecord | undefined;
  nonces: NonceSet;
  nowSeconds: number;
}

export interface VerifiedRequest {
  session: SessionRecord;
  message: NfRequestMessage;
  signature: Hex;
}

/**
 * Checks a request against NF-REQ-1 and the session cache.
 *
 * Order is deliberate. The session is looked up first because every later answer is about a
 * session. Freshness and the target come next, because they are cheap and a stale or mismatched
 * request never needs a signature recovery. The signature is checked before the nonce is claimed:
 * claiming first would let anyone burn a session's nonces with unsigned junk.
 *
 * Nothing in here reads a network address. Many agents share a few Nym exit addresses, so an
 * address is not evidence about a caller and must never become one.
 */
export async function verifyRequest(request: IncomingRequest, options: VerifyOptions): Promise<VerifiedRequest> {
  const sessionId = readSessionId(request.headers);
  const session = options.lookup(sessionId);

  const blocked = blockReason(session, BigInt(options.nowSeconds));
  if (blocked !== null) throw new GateRejection(blocked);
  // `blockReason` returns a reason for an undefined session, so this is narrowed by now.
  const known = session as SessionRecord;

  const ts = readTimestamp(request.headers);
  if (checkFreshness(ts, BigInt(options.nowSeconds)) !== "fresh") {
    throw new GateRejection("stale_request");
  }
  if (options.nonces.isInsideBootGuard(Number(ts), options.nowSeconds)) {
    throw new GateRejection("stale_request");
  }

  const nonce = readNonce(request.headers);
  const signature = readSignature(request.headers);

  // The gate compares the raw target against its own canonical form rather than normalising first.
  // Normalising first would let two different targets collapse onto one signed path, so the
  // signature would cover a path that was not the one served.
  const target = canonicalTargetOf(request, options.publicOrigin);
  if (target === undefined) throw new GateRejection("bad_signature");

  const message: NfRequestMessage = {
    origin: options.publicOrigin,
    sessionId,
    method: target.method,
    path: target.path,
    contentType: canonicalContentType(request.headers),
    bodyHash: hashBody(request.body),
    ts,
    nonce: nonceToBytes32(nonce),
  };

  let signer: Address;
  try {
    signer = await recoverRequestSigner({
      chainId: options.chainId,
      vault: options.vault,
      message,
      signature,
    });
  } catch {
    throw new GateRejection("bad_signature");
  }

  if (signer.toLowerCase() !== known.sessionKey.toLowerCase()) {
    throw new GateRejection("bad_signature");
  }

  if (!options.nonces.claim(sessionId, nonce, options.nowSeconds)) {
    throw new GateRejection("replay");
  }

  return { session: known, message, signature };
}

/** The method and path asked for, or undefined when they are not written in the one form that is served. */
export function canonicalTargetOf(
  request: Pick<IncomingRequest, "method" | "target">,
  publicOrigin: string,
): CanonicalTarget | undefined {
  try {
    const target = canonicalizeTarget(new URL(request.target, publicOrigin), request.method);
    return target.path === request.target ? target : undefined;
  } catch {
    return undefined;
  }
}

/** A session id that is not decimal digits names no session, so it is unknown rather than malformed. */
function readSessionId(headers: Headers): bigint {
  const raw = headers.get(NF_HEADERS.session);
  if (raw === null || !/^[0-9]+$/.test(raw)) throw new GateRejection("unknown_session");
  const sessionId = BigInt(raw);
  if (sessionId === 0n) throw new GateRejection("unknown_session");
  return sessionId;
}

/** A missing or unreadable timestamp cannot be inside the window, so it is stale. */
function readTimestamp(headers: Headers): bigint {
  const raw = headers.get(NF_HEADERS.ts);
  if (raw === null || !/^[0-9]{1,20}$/.test(raw)) throw new GateRejection("stale_request");
  const ts = BigInt(raw);
  // Beyond uint64 it is not a timestamp at all, and the signed field could not hold it.
  if (ts > 2n ** 64n - 1n) throw new GateRejection("stale_request");
  return ts;
}

function readNonce(headers: Headers): Hex {
  const raw = headers.get(NF_HEADERS.nonce);
  if (raw === null || !/^0x[0-9a-fA-F]{32}$/.test(raw)) throw new GateRejection("bad_signature");
  return raw.toLowerCase() as Hex;
}

function readSignature(headers: Headers): Hex {
  const raw = headers.get(NF_HEADERS.sig);
  if (raw === null || !/^0x[0-9a-fA-F]{130}$/.test(raw)) throw new GateRejection("bad_signature");
  return raw as Hex;
}

/** Re-exported so a caller can show the window without importing the client directly. */
export { MAX_REQUEST_AGE_SECONDS };
