// Stable error codes. The gate answers with the same strings in its JSON error bodies
// (see the gate error list in the architecture doc), so a caller can branch on them.

/** Codes the client itself raises, before a request goes out. */
export const CLIENT_ERROR_CODES = [
  "bad_session_string",
  "bad_session_id",
  "bad_private_key",
  "bad_signer",
  "bad_url",
  "insecure_url",
  "wrong_origin",
  "unhashable_body",
  "budget_spent",
] as const;

export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];

/** Codes a gate answers with, none of which costs anything. Kept here so the client and the gate cannot drift apart. */
export const GATE_ERROR_CODES = [
  "allowance_exhausted",
  "daily_limit_reached",
  "session_revoked",
  "session_expired",
  "unknown_session",
  "bad_signature",
  "stale_request",
  "replay",
  "route_not_served",
  "session_not_ready",
  "chain_unavailable",
  "payload_too_large",
  "upstream_unavailable",
] as const;

export type GateErrorCode = (typeof GATE_ERROR_CODES)[number];

/**
 * An error raised by the client before anything reached the network.
 *
 * The message never carries a key, a signature or a request body. A session string is the one
 * input that holds a secret, so a parse failure says which part was wrong and never echoes it.
 */
export class NullFetchClientError extends Error {
  public readonly code: ClientErrorCode;

  public constructor(code: ClientErrorCode, message: string) {
    super(message);
    this.name = "NullFetchClientError";
    this.code = code;
  }
}

export function isGateErrorCode(value: unknown): value is GateErrorCode {
  return typeof value === "string" && (GATE_ERROR_CODES as readonly string[]).includes(value);
}
