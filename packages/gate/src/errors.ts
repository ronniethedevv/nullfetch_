import type { GateErrorCode } from "@nullfetch/client";

/**
 * The HTTP status each rejection carries.
 *
 * 403 for a session that may not be used, 401 for a request that is not provably from the session
 * key, 409 for a nonce already seen, 402 for an allowance that is spent, 404 for a route the seller
 * does not sell. Nothing here depends on who the caller is at the network level, because many agents
 * share a few Nym exit addresses.
 */
export const REJECTION_STATUS: Record<GateErrorCode, number> = {
  unknown_session: 403,
  session_revoked: 403,
  session_expired: 403,
  bad_signature: 401,
  stale_request: 401,
  replay: 409,
  allowance_exhausted: 402,
  route_not_served: 404,
};

/** A rejection the gate answers with. The body is `{ "error": code }` and nothing else. */
export class GateRejection extends Error {
  public readonly code: GateErrorCode;
  public readonly status: number;

  public constructor(code: GateErrorCode) {
    super(code);
    this.name = "GateRejection";
    this.code = code;
    this.status = REJECTION_STATUS[code];
  }

  /**
   * The response body.
   *
   * Only the code. A reason, a remaining balance or a session field would each tell a caller
   * something about a session it has not proved it holds.
   */
  public body(): { error: GateErrorCode } {
    return { error: this.code };
  }
}

/** Thrown at startup, before the gate serves anything. These are configuration faults. */
export class GateStartupError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "GateStartupError";
  }
}
