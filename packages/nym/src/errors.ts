/**
 * Every failure in this package is a refusal to send, never a fallback.
 *
 * I12: in Nym mode nothing may reach a routed host directly. The obvious response to a tunnel
 * that will not come up is a timeout and a retry on the global `fetch`, and that is exactly the
 * bug: it would send the request from the agent's own address while the code still reported
 * "routed". So these errors exist to be thrown, and no code path in this package catches one and
 * sends anyway.
 */
export const NYM_ERROR_CODES = [
  /** `setupMixTunnel` rejected. The memoized promise is cleared so the next call tries again. */
  "tunnel_setup_failed",
  /** The tunnel came up and nothing came back through it, so it was given up on before any request was made. */
  "exit_silent",
  /** A routed request was made before the tunnel was ready. */
  "tunnel_not_ready",
  /** The tunnel is being built, and the request did not wait for it any longer. */
  "still_connecting",
  /** The tunnel is up and a free request to the seller got no answer, so no paid one was sent. */
  "seller_not_reached",
  /** The tunnel was shut down, or a request was made after `disconnect`. */
  "tunnel_closed",
  /** The destination cannot be routed: not HTTPS, or not port 443. */
  "not_routable",
  /** A direct connection was observed to something other than Nym's own infrastructure. */
  "bypass_detected",
] as const;

export type NymErrorCode = (typeof NYM_ERROR_CODES)[number];

export class NymError extends Error {
  public readonly code: NymErrorCode;
  /** The destination, when the error is about one. Host and port only, never a path or a body. */
  public readonly destination?: string;

  public constructor(code: NymErrorCode, message: string, destination?: string) {
    super(message);
    this.name = "NymError";
    this.code = code;
    if (destination !== undefined) this.destination = destination;
  }
}

export function isNymError(error: unknown, code?: NymErrorCode): error is NymError {
  if (!(error instanceof NymError)) return false;
  return code === undefined || error.code === code;
}

/**
 * What went wrong with the mixnet itself, when that is what is behind an error, however deep in it.
 *
 * Undefined for a request that failed on its way somewhere: that names the host, and an RPC endpoint's can hold a key.
 */
export function mixnetProblem(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof NymError) return cause.destination === undefined ? cause.message : undefined;
  }
  return undefined;
}
