import { NymError } from "./errors.ts";

/** How many times to ask before giving up on reaching a host. */
const ATTEMPTS = 3;

/**
 * Opens the way to a seller, before anything signed or paid goes down it.
 *
 * The first routed request to a host looks its name up and makes a TLS connection, all of it over the mixnet, and
 * on a slow link that takes half a minute or fails. A paid request is the wrong one to spend on that: it is signed
 * with a time the gate stops accepting after a minute, and it cannot be repeated when it fails, because a call that
 * got no answer may still have been charged for. This asks for something free instead, as often as it takes. The
 * tunnel keeps the connection, so the paid request that follows is one round trip.
 *
 * Any answer will do, a refusal included. When it throws, nothing has been signed and nothing can have been charged.
 */
export async function openRoute(routedFetch: typeof globalThis.fetch, origin: string): Promise<void> {
  const url = new URL("/nf/whoami", origin).href;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await routedFetch(url, { headers: { accept: "application/json" } });
      // Read to the end, or the connection cannot be used again.
      await response.arrayBuffer();
      return;
    } catch (error) {
      // These are decisions, not bad luck: the same request would be refused again.
      if (error instanceof NymError && error.code !== "tunnel_not_ready") throw error;
      if (attempt < ATTEMPTS) continue;
      throw new NymError(
        "seller_not_reached",
        `The seller could not be reached through the mixnet in ${ATTEMPTS} tries, so the paid call was not sent and nothing was charged. Try again: the mixnet is slower at some times than at others.`,
        new URL(origin).host,
      );
    }
  }
}
