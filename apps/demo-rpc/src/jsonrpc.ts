/**
 * What the demo seller will forward to a JSON-RPC upstream.
 *
 * The gate charges one price per HTTP request, so what counts as "one call" has to be settled
 * here rather than left to the upstream. Two shapes would otherwise break that:
 *
 * - A JSON-RPC batch is an array of calls in one request. Forwarding it would serve many calls for
 *   the price of one, which is the seller underselling itself rather than a buyer being
 *   overcharged, but it still makes the published price a fiction. The demo seller refuses batches
 *   and says so.
 * - Some methods are unbounded work (`debug_traceBlockByNumber` over a full block), and a flat
 *   per-call price cannot cover them. The demo seller serves a read-only allowlist.
 */

/** Methods the demo seller serves. Read-only, bounded, and what an agent actually needs. */
export const ALLOWED_METHODS: readonly string[] = [
  "eth_blockNumber",
  "eth_call",
  "eth_chainId",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getStorageAt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
  "net_version",
  "web3_clientVersion",
];

export type RpcCheck =
  | { ok: true; method: string }
  | { ok: false; code: "batch_not_supported" | "invalid_request" | "method_not_allowed"; message: string };

/**
 * Checks one JSON-RPC request body.
 *
 * The body is parsed only to read `method`. What is forwarded upstream is the raw bytes the client
 * signed, never a re-serialization: `JSON.parse` followed by `JSON.stringify` is not the identity
 * on key order, whitespace or number formatting, so a round trip would forward something the
 * signature does not cover.
 */
export function checkRpcBody(body: Uint8Array | undefined, allowed: readonly string[] = ALLOWED_METHODS): RpcCheck {
  if (body === undefined || body.byteLength === 0) {
    return { ok: false, code: "invalid_request", message: "A JSON-RPC call needs a body." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, code: "invalid_request", message: "The body is not JSON." };
  }

  if (Array.isArray(parsed)) {
    return {
      ok: false,
      code: "batch_not_supported",
      message: "The price is per call, so a batch of calls in one request is not served. Send them one at a time.",
    };
  }

  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, code: "invalid_request", message: "The body is not a JSON-RPC request object." };
  }

  const method = (parsed as { method?: unknown }).method;
  if (typeof method !== "string" || method.length === 0) {
    return { ok: false, code: "invalid_request", message: "The request has no method." };
  }

  if (!allowed.includes(method)) {
    return {
      ok: false,
      code: "method_not_allowed",
      message: `${method} is not served here. The demo seller serves bounded read-only methods.`,
    };
  }

  return { ok: true, method };
}

/** A JSON-RPC error body, with the request's own id when it has one. */
export function rpcErrorBody(code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } });
}
