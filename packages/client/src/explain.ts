import type { GateErrorCode } from "./errors.ts";
import { MAX_CLOCK_SKEW_SECONDS, MAX_REQUEST_AGE_SECONDS } from "./sign.ts";

/**
 * Each refusal in words, with what to do next.
 *
 * A gate answers with the code alone. This is the other half, on the buyer's side, so that every
 * place that shows a refusal says the same thing. Keyed by the gate's own union, so a code with no
 * sentence is a build error.
 */
export const GATE_ERROR_HELP: Readonly<Record<GateErrorCode, string>> = {
  allowance_exhausted:
    "This app does not have enough of its budget left for that call. Open another session, or raise the cap on a new one.",
  daily_limit_reached:
    "This app has used what its buyer allows it in one day. More becomes available at midnight UTC. Nothing was charged.",
  session_revoked: "The buyer revoked this app. Nothing more can be spent on this session.",
  session_expired: "This session has expired. Open a new one.",
  unknown_session:
    "The seller does not know this session. Check the id in the session string, and that this seller settles against the same vault the app was approved on.",
  stale_request: `The seller refused the timestamp. This machine's clock is more than ${MAX_CLOCK_SKEW_SECONDS} seconds ahead of the seller's, or more than ${MAX_REQUEST_AGE_SECONDS} seconds behind it. Set the clock right and try again.`,
  replay: "That request was already sent. Each signed request can be used once, and the seller remembers the nonce.",
  bad_signature: "The signature did not match. Check the session string and the origin.",
  route_not_served: "This seller does not sell that method and path. Nothing was charged.",
  session_not_ready:
    "The seller knows this session but cannot read its budget yet. Zama's network has to decrypt it, which takes seconds as a rule and minutes when that network is slow. Nothing was charged. Try again in a minute.",
  chain_unavailable:
    "The seller cannot read the chain right now, so it could not tell if a session had been revoked, and it is taking no calls. Nothing was charged. Try again in a minute.",
  payload_too_large: "That request is larger than this seller takes. Nothing was charged.",
  upstream_unavailable: "The API behind this seller did not answer it. Nothing was charged.",
};
