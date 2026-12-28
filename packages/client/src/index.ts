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
import { isFreePage, unitsCharged } from "./charged.ts";
import { isCredentialHeader } from "./credentials.ts";
import { GATE_ERROR_CODES, NullFetchClientError, isGateErrorCode } from "./errors.ts";
import type { ClientErrorCode, GateErrorCode } from "./errors.ts";
import { GATE_ERROR_HELP } from "./explain.ts";
import {
  INFO_BYTES,
  INFO_PATH,
  MOST_EXAMPLES,
  MOST_SAMPLE,
  MOST_WORDS,
  SITE_REPORT_PATH,
  askSite,
  cheapest,
  describeAnswer,
  isSameListing,
  publicOrigin,
  readSiteInfo,
  readSiteReport,
  whatIsMissing,
} from "./listing.ts";
import type { Asked, CallExample, ListingId, SiteAnswer, SiteInfo, SiteReport, SiteReportJson } from "./listing.ts";
import { pairingCode } from "./pairing.ts";
import {
  NF_RECEIPT_TYPES,
  RECEIPT_PATH,
  joinReceipt,
  readReceipt,
  receiptMatches,
  receiptSigners,
  requestDigest,
  sha256,
} from "./receipt.ts";
import type { Receipt, ReceiptMessage, ReceiptSigners } from "./receipt.ts";
import { parseSessionId, parseSessionString, readSessionFromStdin } from "./session.ts";
import type { ParsedSession } from "./session.ts";
import {
  CHARGED_HEADER,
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
import type { NfRequestMessage, SignedNfRequest, TypedDataSigner } from "./sign.ts";

export {
  canonicalContentType,
  canonicalizeTarget,
  hashBody,
  impliedContentType,
  isLoopbackHost,
  EMPTY_BODY_HASH,
  INFO_BYTES,
  INFO_PATH,
  MOST_EXAMPLES,
  MOST_SAMPLE,
  MOST_WORDS,
  SITE_REPORT_PATH,
  askSite,
  cheapest,
  describeAnswer,
  isSameListing,
  publicOrigin,
  readSiteInfo,
  readSiteReport,
  whatIsMissing,
  NullFetchClientError,
  GATE_ERROR_CODES,
  GATE_ERROR_HELP,
  isCredentialHeader,
  isFreePage,
  isGateErrorCode,
  pairingCode,
  parseSessionId,
  parseSessionString,
  readSessionFromStdin,
  CHARGED_HEADER,
  MAX_CLOCK_SKEW_SECONDS,
  MAX_REQUEST_AGE_SECONDS,
  NF_HEADERS,
  NF_PRIMARY_TYPE,
  NF_RECEIPT_TYPES,
  NF_REQUEST_TYPES,
  RECEIPT_PATH,
  buildDomain,
  checkFreshness,
  nonceFromBytes32,
  nonceToBytes32,
  randomNonce,
  readReceipt,
  receiptMatches,
  receiptSigners,
  recoverRequestSigner,
  requestDigest,
  sha256,
  signRequestMessage,
  unitsCharged,
};
export type {
  Asked,
  CallExample,
  CanonicalTarget,
  ClientErrorCode,
  GateErrorCode,
  HashableBody,
  ListingId,
  NfRequestMessage,
  ParsedSession,
  Receipt,
  ReceiptMessage,
  ReceiptSigners,
  SiteAnswer,
  SiteInfo,
  SiteReport,
  SiteReportJson,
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
  /**
   * The seller's gate, as a bare origin. The client signs for this one and refuses any other.
   *
   * An answer can hold a link to anywhere, and a session is good at one seller. Signing for another
   * host would not let it spend anything, but it would hand it the session's number, which leads on
   * chain to the buyer's address.
   */
  origin: string | URL;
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

export interface SignedRequest extends SignedNfRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
}

export interface NullFetchClient {
  readonly sessionId: bigint;
  /** The session key's address. The vault recorded this when the session opened. */
  readonly address: Address | undefined;
  /** The seller this client signs for. */
  readonly origin: string;
  /**
   * Signs and sends one request, to a whole URL or to a path on the seller, such as `/v1/search`.
   *
   * Never repeats a call that may have been served, and hands a redirect back rather than following it: either
   * would be another paid call, and that is the caller's to make. One refusal is answered here. When the seller
   * turns a call away because this machine's clock is wrong, nothing was served, so the call is signed again by
   * the seller's clock and sent once more. The calls after it start out right.
   */
  fetch(url: string | URL, init?: NullFetchRequestInit): Promise<Response>;
  /**
   * Gets the seller's signed receipt for an answer this client was given, within ten minutes of it. Free.
   *
   *     const response = await client.fetch("/v1/search?q=cats");
   *     const body = new Uint8Array(await response.arrayBuffer());
   *     const receipt = await client.receipt(response, body);
   *
   * `undefined` when there is none, or when it is not for this request, this status, this cost and these bytes. It
   * proves what the seller answered and not that the answer is right. `receiptSigners` says whose key signed it.
   *
   * It also has the seller's total for the session. That is not checked here, because this client does not know what
   * the session was charged before it.
   *
   * @param response  The object `fetch` returned, not a copy.
   * @param body  The whole of its body.
   */
  receipt(response: Response, body: Uint8Array): Promise<Receipt | undefined>;
  /** Signs without sending, for tests, for a proxy, and for the agent's own transport. */
  sign(url: string | URL, init?: NullFetchRequestInit): Promise<SignedRequest>;
}

const DEFAULT_ROUTED_TIMEOUT_MS = 60_000;

/**
 * How far a seller's clock can be from this machine's and still be believed.
 *
 * Someone who set the time by hand in the wrong time zone is hours out. Past a day, it is not a clock that needs
 * a correction but a machine that does.
 */
const MOST_CLOCK_ERROR_SECONDS = 86_400;

export function createNullFetchClient(options: NullFetchClientOptions): NullFetchClient {
  const { sessionId, signer, address } = resolveIdentity(options);
  const origin = sellerOrigin(options.origin);
  const fetchImpl = options.fetch ?? defaultFetch();
  const routed = options.routed === true;
  const timeoutMs = options.timeoutMs ?? (routed ? DEFAULT_ROUTED_TIMEOUT_MS : undefined);
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const nonce = options.nonce ?? randomNonce;
  /** Seconds to add to this machine's clock to get the seller's. Learnt from the seller, and only when it refuses. */
  let clockError = 0;
  /** What was signed for each answer, for as long as the caller holds on to it. */
  const asked = new WeakMap<Response, SignedRequest>();

  async function sign(url: string | URL, init: NullFetchRequestInit = {}): Promise<SignedRequest> {
    const destination = resolveOn(url, origin);
    const target = canonicalizeTarget(destination, init.method ?? "GET");
    if (target.origin !== origin) {
      throw new NullFetchClientError(
        "wrong_origin",
        `This session pays ${origin}, and the request is for ${target.origin}. Nothing was signed or sent.`,
      );
    }
    if (routed) requireRoutableDestination(destination, target);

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
      ts: BigInt(now() + clockError),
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
      url: destination.href,
      method: target.method,
      headers: Object.fromEntries(headers.entries()),
      message,
      signature,
    };
  }

  async function sendOnce(url: string | URL, init: NullFetchRequestInit): Promise<Response> {
    const signed = await sign(url, init);
    const signal = combineSignals(init.signal, timeoutMs);

    // Only these reach the network. `redirect: "manual"` because the signature covers one address:
    // sent on to the next, it would be refused there, and the caller would see that refusal in
    // place of where the API had pointed them.
    const request: RequestInit = {
      method: signed.method,
      headers: signed.headers,
      redirect: "manual",
    };
    if (init.body !== null && init.body !== undefined) {
      request.body = init.body as BodyInit;
    }
    if (signal !== undefined) {
      request.signal = signal;
    }

    // One attempt. A timeout or an abort does not cancel a request already in the mixnet, so the
    // gate may still have served and metered it; retrying here would charge the buyer twice.
    const response = await fetchImpl(signed.url, request);
    asked.set(response, signed);
    return response;
  }

  return {
    sessionId,
    address,
    origin,
    sign,
    async fetch(url, init = {}) {
      const response = await sendOnce(url, init);
      const learnt = await clockErrorBy(response, now);
      if (learnt === undefined || learnt === clockError) return response;
      clockError = learnt;
      await response.body?.cancel();
      return sendOnce(url, init);
    },
    async receipt(response, body) {
      const signed = asked.get(response);
      if (signed === undefined) return undefined;
      const { sessionId: session, nonce: padded } = signed.message;
      const signal = combineSignals(undefined, timeoutMs);
      try {
        const answer = await fetchImpl(`${origin}${RECEIPT_PATH}${session}/${nonceFromBytes32(padded)}`, {
          redirect: "manual",
          ...(signal === undefined ? {} : { signal }),
        });
        if (!answer.ok) return undefined;
        const receipt = joinReceipt(options.chainId, options.vault, signed, await answer.json());
        if (receipt === undefined) return undefined;
        const { status, units, bodySha256 } = receipt.answer;
        const isForThis =
          status === response.status &&
          units === unitsCharged(response, new URL(signed.url).pathname) &&
          bodySha256.toLowerCase() === (await sha256(body)) &&
          (await receiptSigners(receipt)) !== undefined;
        return isForThis ? receipt : undefined;
      } catch {
        // The answer is already here and paid for. Going without a receipt must not lose it.
        return undefined;
      }
    },
  };
}

/**
 * A `fetch` that pays its seller from the session and leaves every other address to `rest`.
 *
 * For an agent that also pays elsewhere with x402. Put it underneath the x402 wrapper, and what is spent at this
 * seller stays private:
 *
 *     const fetchPaid = wrapFetchWithPayment(sessionFetch(client), x402);
 *
 * A 402 from this seller is thrown and not returned. The wrapper would answer it by paying in public from the
 * wallet, and a session that has run out is no reason to do that.
 */
export function sessionFetch(
  client: NullFetchClient,
  rest: typeof globalThis.fetch = defaultFetch(),
): typeof globalThis.fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== client.origin) return rest(request);
    const { url, method, headers, signal } = request;
    const body = request.body === null ? undefined : new Uint8Array(await request.arrayBuffer());
    const response = await client.fetch(url, { method, headers, body, signal });
    if (response.status !== 402) return response;
    await response.body?.cancel();
    throw new NullFetchClientError(
      "budget_spent",
      `${client.origin} answered 402: this session does not have enough left for that call. It was not paid for in any other way.`,
    );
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

/**
 * How far this machine's clock is from the seller's, if that is why the seller turned the call away.
 *
 * Only for a refusal by the gate itself, which is free: an answer from the API behind it says what it cost, and a
 * refusal does not. The `Date` was written before the answer travelled, so what comes out is a little behind the
 * seller's clock and never ahead of it, and behind is the side a gate allows more on.
 *
 * A seller that lies about the time gets a request signed for that time, for itself alone. It counts the calls
 * anyway, so there is nothing in it for the seller.
 */
async function clockErrorBy(response: Response, now: () => number): Promise<number | undefined> {
  if (response.status !== 401 || response.headers.has(CHARGED_HEADER)) return undefined;
  const sellersTime = Date.parse(response.headers.get("date") ?? "") / 1000;
  const difference = Math.floor(sellersTime) - now();
  if (!(Math.abs(difference) <= MOST_CLOCK_ERROR_SECONDS)) return undefined;
  // From a copy, so that the caller can still read the answer if this is not the refusal it looks like.
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  return (body as { error?: unknown } | null | undefined)?.error === "stale_request" ? difference : undefined;
}

function defaultFetch(): typeof globalThis.fetch {
  const global = globalThis.fetch;
  if (typeof global !== "function") {
    throw new NullFetchClientError("bad_signer", "No global fetch in this runtime. Pass one with the fetch option.");
  }
  return global.bind(globalThis);
}

/** A listing's address with a slash on the end is the same origin. One with a path is a mistake. */
function sellerOrigin(origin: string | URL): string {
  const problem = "The origin option must be the seller's address with no path, such as https://api.example.com.";
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new NullFetchClientError("bad_url", problem);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    throw new NullFetchClientError("bad_url", problem);
  }
  return canonicalizeTarget(url).origin;
}

function resolveOn(url: string | URL, origin: string): URL {
  try {
    return new URL(url, origin);
  } catch {
    throw new NullFetchClientError("bad_url", "The request URL could not be parsed.");
  }
}

/** Nym's exit policy accepts port 443, and plain HTTP would be readable at the exit. */
function requireRoutableDestination(parsed: URL, target: CanonicalTarget): void {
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
