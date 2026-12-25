import type { GateErrorCode } from "@nullfetch/client";

/**
 * The HTTP status each rejection carries.
 *
 * 403 for a session that may not be used, 401 for a request that is not provably from the session
 * key, 409 for a nonce already seen, 402 for an allowance that is spent, or spent for today, 404 for a route the seller
 * does not sell, 413 for a body over the seller's limit, 502 for an API that did not answer, and 503 for
 * what a wait will mend: a session whose amounts are not decrypted yet, or a gate that cannot see the
 * chain. Nothing here depends on who the caller is at the network level, because many agents share a few
 * Nym exit addresses.
 */
export const REJECTION_STATUS: Record<GateErrorCode, number> = {
  unknown_session: 403,
  session_revoked: 403,
  session_expired: 403,
  bad_signature: 401,
  stale_request: 401,
  replay: 409,
  allowance_exhausted: 402,
  daily_limit_reached: 402,
  route_not_served: 404,
  session_not_ready: 503,
  chain_unavailable: 503,
  payload_too_large: 413,
  upstream_unavailable: 502,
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

/** Where viem and the Zama SDK stop saying what went wrong and start on the request that was made. */
const ABOUT_THE_REQUEST =
  /^(url|status|request body|body|(raw|contract) call|request arguments|estimate gas|docs|details|version)\b/i;

/**
 * An error in one line, for a log.
 *
 * What a library writes after the reason is the request itself: the address of the RPC endpoint, which can hold the
 * seller's key to it, and on the way to a settlement or a decryption the encrypted inputs or the permit.
 */
export function oneLine(error: unknown): string {
  if (error instanceof GateStartupError) return error.message;
  if (!(error instanceof Error)) return "unknown error";
  const lines = error.message.split("\n").map((line) => line.trim());
  const end = lines.findIndex((line) => ABOUT_THE_REQUEST.test(line));
  const said = end === -1 ? lines : lines.slice(0, end);
  const status = statusOf(error);
  if (status !== undefined) said.push(`Status ${status}.`);
  const { details } = error as { details?: unknown };
  if (typeof details === "string") said.push(details.split("\n", 1)[0] ?? "");
  const text = said.filter((line) => line !== "").join(" ");
  return text
    .replace(/\b(https?|wss?):\/\/[^\s"')]+/gi, (url) => (URL.canParse(url) ? new URL(url).host : "a URL"))
    .slice(0, 400);
}

/** What the endpoint answered with, which viem keeps on the cause of what it throws. */
function statusOf(error: Error): number | undefined {
  let at: unknown = error;
  for (let depth = 0; at instanceof Error && depth < 10; depth += 1) {
    const { status } = at as { status?: unknown };
    if (typeof status === "number") return status;
    at = at.cause;
  }
  return undefined;
}
