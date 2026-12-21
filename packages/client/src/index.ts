// @nullfetch/client: signs requests with a session key (NF-REQ-1).
//
// The client never logs anything, never retries a paid call, and holds no Nym dependency: pass
// `fetch: mixFetch` to route through the mixnet.

import type { Address, Hex } from "viem";
import {
  canonicalContentType,
  canonicalizeTarget,
  hashBody,
  impliedContentType,
  isLoopbackHost,
  EMPTY_BODY_HASH,
} from "./canonical.ts";
import type { CanonicalTarget, HashableBody } from "./canonical.ts";
import { GATE_ERROR_CODES, NullFetchClientError, isGateErrorCode } from "./errors.ts";
import type { ClientErrorCode, GateErrorCode } from "./errors.ts";
import { parseSessionId, parseSessionString } from "./session.ts";
import type { ParsedSession } from "./session.ts";
import {
  MAX_CLOCK_SKEW_SECONDS,
  MAX_REQUEST_AGE_SECONDS,
  NF_HEADERS,
  NF_PRIMARY_TYPE,
  NF_REQUEST_TYPES,
  buildDomain,
  checkFreshness,
  nonceFromBytes32,
  nonceToBytes32,
  randomNonce,
  recoverRequestSigner,
  signRequestMessage,
} from "./sign.ts";
import type { NfRequestMessage, TypedDataSigner } from "./sign.ts";

export {
  canonicalContentType,
  canonicalizeTarget,
  hashBody,
  impliedContentType,
  isLoopbackHost,
  EMPTY_BODY_HASH,
  NullFetchClientError,
  GATE_ERROR_CODES,
  isGateErrorCode,
  parseSessionId,
  parseSessionString,
  MAX_CLOCK_SKEW_SECONDS,
  MAX_REQUEST_AGE_SECONDS,
  NF_HEADERS,
  NF_PRIMARY_TYPE,
  NF_REQUEST_TYPES,
  buildDomain,
  checkFreshness,
  nonceFromBytes32,
  nonceToBytes32,
  randomNonce,
  recoverRequestSigner,
  signRequestMessage,
};
export type {
  CanonicalTarget,
  ClientErrorCode,
  GateErrorCode,
  HashableBody,
  NfRequestMessage,
  ParsedSession,
  TypedDataSigner,
};

/** The subset of `RequestInit` the client sends. Anything else is dropped before the network. */
export interface NullFetchRequestInit {
  method?: string;
  headers?: HeadersInit;
  body?: HashableBody;
  signal?: AbortSignal;
}

export interface NullFetchClientOptions {
  /**
   * `<sessionId>:<privateKeyHex>`, as the buyer's app shows it once. Read it from an environment
   * variable or stdin, never from a command-line argument.
   */
  session?: string;
  /** The other key mode: the app holds its own key and the buyer pasted its address. */
  sessionId?: bigint | string;
  /** A viem account, or a wallet client bound to one. Goes with `sessionId`. */
  signer?: TypedDataSigner;
  chainId: number;
  /** The vault, which is the EIP-712 `verifyingContract`. */
  vault: Address;
  /** Defaults to the global `fetch`. Pass `mixFetch` to route through Nym. */
  fetch?: typeof globalThis.fetch;
  /**
   * True when the `fetch` above leaves through the mixnet. The client then requires HTTPS on port
   * 443, which is what Nym's exit policy accepts and what keeps the traffic unreadable at the exit.
   */
  routed?: boolean;
  /** Milliseconds before the client gives up. Defaults to 60,000 when routed, none otherwise. */
  timeoutMs?: number;
  /** Unix seconds. Injectable so tests do not depend on the clock. */
  now?: () => number;
  /** 16 random bytes as hex. Injectable so tests can pin a nonce. */
  nonce?: () => Hex;
}

export interface SignedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  message: NfRequestMessage;
  signature: Hex;
}

export interface NullFetchClient {
  readonly sessionId: bigint;
  /** The session key's address. The vault recorded this when the session opened. */
  readonly address: Address | undefined;
  /** Signs and sends one request. Never retries: a paid call is the caller's to repeat. */
  fetch(url: string | URL, init?: NullFetchRequestInit): Promise<Response>;
  /** Signs without sending, for tests, for a proxy, and for the agent's own transport. */
  sign(url: string | URL, init?: NullFetchRequestInit): Promise<SignedRequest>;
}

const DEFAULT_ROUTED_TIMEOUT_MS = 60_000;

export function createNullFetchClient(options: NullFetchClientOptions): NullFetchClient {
  const { sessionId, signer, address } = resolveIdentity(options);
  const fetchImpl = options.fetch ?? defaultFetch();
  const routed = options.routed === true;
  const timeoutMs = options.timeoutMs ?? (routed ? DEFAULT_ROUTED_TIMEOUT_MS : undefined);
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const nonce = options.nonce ?? randomNonce;

  async function sign(url: string | URL, init: NullFetchRequestInit = {}): Promise<SignedRequest> {
    const target = canonicalizeTarget(url, init.method ?? "GET");
    if (routed) requireRoutableDestination(url, target);

    const headers = new Headers(init.headers ?? {});
    rejectReservedHeaders(headers);

    // Set before signing. Otherwise `fetch` adds it from the body type afterwards and the request
    // travels with a content type the signature does not cover.
    const implied = impliedContentType(init.body);
    if (implied !== undefined && !headers.has("content-type")) {
      headers.set("content-type", implied);
    }

    const message: NfRequestMessage = {
      origin: target.origin,
      sessionId,
      method: target.method,
      path: target.path,
      contentType: canonicalContentType(headers),
      bodyHash: hashBody(init.body),
      ts: BigInt(now()),
      nonce: nonceToBytes32(nonce()),
    };

    const signature = await signRequestMessage({
      signer,
      chainId: options.chainId,
      vault: options.vault,
      message,
    });

    const headerNonce = nonceFromBytes32(message.nonce);
    /* v8 ignore next 3 -- nonceToBytes32 produced this value, so it always round-trips. */
    if (headerNonce === null) {
      throw new NullFetchClientError("bad_url", "The nonce could not be put back into header form.");
    }

    headers.set(NF_HEADERS.session, message.sessionId.toString(10));
    headers.set(NF_HEADERS.ts, message.ts.toString(10));
    headers.set(NF_HEADERS.nonce, headerNonce);
    headers.set(NF_HEADERS.sig, signature);
    // The gate forwards headers upstream, and a compressed body would have to be decoded before it
    // could be hashed. NF-REQ-1 does not sign this header, so setting it breaks no signature.
    headers.set("accept-encoding", "identity");

    return {
      url: typeof url === "string" ? url : url.toString(),
      method: target.method,
      headers: Object.fromEntries(headers.entries()),
      message,
      signature,
    };
  }

  return {
    sessionId,
    address,
    sign,
    async fetch(url, init = {}) {
      const signed = await sign(url, init);
      const signal = combineSignals(init.signal, timeoutMs);

      // Only these reach the network. `redirect: "error"` because a redirected POST becomes a
      // bodiless GET, which would be served against a signature that covered a body.
      const request: RequestInit = {
        method: signed.method,
        headers: signed.headers,
        redirect: "error",
      };
      if (init.body !== null && init.body !== undefined) {
        request.body = init.body as BodyInit;
      }
      if (signal !== undefined) {
        request.signal = signal;
      }

      // One attempt. A timeout or an abort does not cancel a request already in the mixnet, so the
      // gate may still have served and metered it; retrying here would charge the buyer twice.
      return fetchImpl(signed.url, request);
    },
  };
}

function resolveIdentity(options: NullFetchClientOptions): {
  sessionId: bigint;
  signer: TypedDataSigner;
  address: Address | undefined;
} {
  const hasSessionString = options.session !== undefined;
  const hasOwnKey = options.sessionId !== undefined || options.signer !== undefined;

  if (hasSessionString && hasOwnKey) {
    throw new NullFetchClientError(
      "bad_signer",
      "Pass either a session string or a sessionId with a signer, not both.",
    );
  }

  if (hasSessionString) {
    const parsed = parseSessionString(options.session as string);
    return { sessionId: parsed.sessionId, signer: parsed.account, address: parsed.address };
  }

  if (options.sessionId === undefined || options.signer === undefined) {
    throw new NullFetchClientError("bad_signer", "Pass a session string, or a sessionId together with a signer.");
  }

  const sessionId = typeof options.sessionId === "bigint" ? options.sessionId : parseSessionId(options.sessionId);
  if (sessionId === 0n) {
    throw new NullFetchClientError("bad_session_id", "Session ids start at 1, so 0 is not a session.");
  }

  const signer = options.signer;
  if (typeof signer.signTypedData !== "function") {
    throw new NullFetchClientError("bad_signer", "A signer must have a signTypedData method.");
  }

  const maybeAddress = (signer as { address?: unknown }).address;
  return {
    sessionId,
    signer,
    address: typeof maybeAddress === "string" ? (maybeAddress as Address) : undefined,
  };
}

function defaultFetch(): typeof globalThis.fetch {
  const global = globalThis.fetch;
  if (typeof global !== "function") {
    throw new NullFetchClientError("bad_signer", "No global fetch in this runtime. Pass one with the fetch option.");
  }
  return global.bind(globalThis);
}

/** Nym's exit policy accepts port 443, and plain HTTP would be readable at the exit. */
function requireRoutableDestination(url: string | URL, target: CanonicalTarget): void {
  const parsed = url instanceof URL ? url : new URL(url);
  if (parsed.protocol !== "https:") {
    throw new NullFetchClientError(
      "insecure_url",
      `A routed request must be https, and ${target.origin} is not. Plain HTTP is readable at the exit gateway.`,
    );
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    throw new NullFetchClientError(
      "insecure_url",
      `A routed request must go to port 443, and ${target.origin} does not. Nym's exit policy accepts 443 for general hosts.`,
    );
  }
}

function rejectReservedHeaders(headers: Headers): void {
  for (const name of Object.values(NF_HEADERS)) {
    if (headers.has(name)) {
      throw new NullFetchClientError(
        "bad_signer",
        `The ${name} header is set by the client. Remove it from the request.`,
      );
    }
  }
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number | undefined): AbortSignal | undefined {
  if (timeoutMs === undefined) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  if (signal === undefined) return timeout;
  return AbortSignal.any([signal, timeout]);
}
