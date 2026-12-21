import { sha256, toHex } from "viem";
import type { Hex } from "viem";
import { NullFetchClientError } from "./errors.ts";

/** What both sides sign about a request's target, derived the same way on each side. */
export interface CanonicalTarget {
  /** Lowercase scheme and host, with the port only when it is not the scheme's default. */
  origin: string;
  /** Uppercase HTTP method. */
  method: string;
  /** `pathname + search` after WHATWG parsing. */
  path: string;
}

/**
 * A body the client can hash without consuming it.
 *
 * A stream, a `Blob` or a `FormData` cannot be hashed and then still sent, so they are refused
 * rather than silently signed as an empty body.
 */
export type HashableBody = string | Uint8Array | ArrayBuffer | ArrayBufferView | null | undefined;

const TEXT = new TextEncoder();

/** sha256 of the empty string, which is what an empty body hashes to. */
export const EMPTY_BODY_HASH: Hex = sha256(new Uint8Array(0));

/**
 * Canonicalises a URL and method.
 *
 * Both sides compute this and the gate compares the raw request target against its own canonical
 * form, rather than normalising before it verifies: normalising first would let two different
 * targets collapse onto one signed path, so the signature would cover a path that was not served.
 *
 * `http` is accepted only for loopback hosts. Over plain `http` to anywhere else the session id
 * and the signature travel in the clear, and a gate that accepts them is a gate whose traffic can
 * be read off the wire, so the client refuses rather than leaving it to the caller to notice.
 */
export function canonicalizeTarget(url: string | URL, method = "GET"): CanonicalTarget {
  let parsed: URL;
  try {
    parsed = url instanceof URL ? url : new URL(url);
  } catch {
    throw new NullFetchClientError("bad_url", "The request URL could not be parsed.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new NullFetchClientError(
      "bad_url",
      `Only http and https are supported, not ${parsed.protocol.replace(":", "")}.`,
    );
  }

  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    throw new NullFetchClientError(
      "insecure_url",
      `Refusing to sign a plain http request to ${parsed.hostname}: the session id and signature would travel in the clear. Use https, or a loopback host for local development.`,
    );
  }

  const canonicalMethod = method.toUpperCase();
  if (!/^[A-Z]+$/.test(canonicalMethod)) {
    throw new NullFetchClientError("bad_url", "The HTTP method must be letters only.");
  }

  return {
    // `URL.origin` already lowercases the host and drops a default port.
    origin: parsed.origin,
    method: canonicalMethod,
    path: `${parsed.pathname}${parsed.search}`,
  };
}

/** True for the hosts that never leave the machine, so plain http is safe on them. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1" || host.endsWith(".localhost")
  );
}

/**
 * sha256 of the raw body, exactly as it will be sent.
 *
 * Hashing what is sent, rather than a re-serialised copy, is what makes the signature cover the
 * bytes the upstream sees. A caller that passes an object gets an error instead of a hash of
 * `[object Object]`.
 */
export function hashBody(body: HashableBody): Hex {
  if (body === null || body === undefined) return EMPTY_BODY_HASH;
  if (typeof body === "string") {
    return body.length === 0 ? EMPTY_BODY_HASH : sha256(toHex(TEXT.encode(body)));
  }
  if (body instanceof Uint8Array) {
    return body.byteLength === 0 ? EMPTY_BODY_HASH : sha256(body);
  }
  if (body instanceof ArrayBuffer) {
    return body.byteLength === 0 ? EMPTY_BODY_HASH : sha256(new Uint8Array(body));
  }
  if (ArrayBuffer.isView(body)) {
    const view = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return view.byteLength === 0 ? EMPTY_BODY_HASH : sha256(view);
  }
  throw new NullFetchClientError(
    "unhashable_body",
    "A request body must be a string or raw bytes. A stream, Blob or FormData cannot be hashed and still sent, so it cannot be signed.",
  );
}

/**
 * The `content-type` a runtime adds for this body when the caller set none.
 *
 * `fetch` fills the header in from the body type, and it does so after the client has signed. A
 * string body would then travel with a `content-type` the signature did not cover, and every such
 * request would be refused as a bad signature. The client sets the header itself instead, so what
 * goes out is what was signed. Raw bytes imply nothing, so nothing is set for them.
 */
export function impliedContentType(body: HashableBody): string | undefined {
  if (typeof body === "string" && body.length > 0) return "text/plain;charset=UTF-8";
  return undefined;
}

/**
 * The `content-type` that is signed: lowercased, or the empty string when there is none.
 *
 * The gate forwards headers upstream and a JSON-RPC proxy behaves differently without a content
 * type, so it is part of what the body hash means and is signed with it.
 */
export function canonicalContentType(headers: HeadersInit | undefined): string {
  if (headers === undefined) return "";
  const found = new Headers(headers).get("content-type");
  return found === null ? "" : found.trim().toLowerCase();
}
