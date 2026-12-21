import { http } from "viem";
import type { HttpTransport } from "viem";
import { assertRoutable } from "./routable.ts";
import { ROUTED_TIMEOUT_MS } from "./tunnel.ts";

export interface NymTransportOptions {
  /** Milliseconds. Defaults to 60,000: a routed JSON-RPC call is seconds, not milliseconds. */
  timeoutMs?: number;
  /** viem retries by default. Zero here: see below. */
  retryCount?: number;
}

/**
 * A viem transport whose requests go through the mixnet.
 *
 * `retryCount` is 0 by default. viem's retry would re-send a call the tunnel may already have
 * delivered, and for a write that means a second transaction attempt from a different exit; the
 * caller decides what to retry.
 */
export function nymHttpTransport(
  rpcUrl: string,
  nymFetch: typeof globalThis.fetch,
  options: NymTransportOptions = {},
): HttpTransport {
  assertRoutable(rpcUrl);
  return http(rpcUrl, {
    fetchFn: nymFetch,
    timeout: options.timeoutMs ?? ROUTED_TIMEOUT_MS,
    retryCount: options.retryCount ?? 0,
    // Batching would put several JSON-RPC calls in one HTTP request. The gate charges per
    // request, so a batched transport would silently underpay a NullFetch seller.
    batch: false,
  });
}
