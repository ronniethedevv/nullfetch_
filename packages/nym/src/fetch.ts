import { NymError } from "./errors.ts";
import { assertRoutable, destinationOf } from "./routable.ts";
import { ROUTED_TIMEOUT_MS } from "./tunnel.ts";
import type { Tunnel } from "./tunnel.ts";

export interface NymFetchOptions {
  /** Milliseconds for one routed call. Defaults to 60,000. */
  timeoutMs?: number;
  /** Called once per routed request, for the Routing Report's flow list. */
  onFlow?: (flow: RoutedFlow) => void;
}

export interface RoutedFlow {
  /** `host:port`. Never a path: a path can carry a session id or an address. */
  destination: string;
  /** What the request was for, where whoever recorded it knows. */
  purpose?: string;
  route: "nym";
  /** Milliseconds, measured around the routed call. */
  ms: number;
  /** An answer came back, whatever its status: a refusal from the seller went there and back too. */
  ok: boolean;
}

/** How the tunnel's own time limits read. It gives no error a type, so its words are all there is. */
const TIMED_OUT = /timed out/i;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A `fetch` that goes through the mixnet or not at all.
 *
 * There is no fallback. A timeout rejects and the caller decides what to do; this function never
 * retries, because a retried paid call can be metered twice: aborting does not cancel a request
 * already inside the tunnel, so the gate may serve and charge for the first one anyway.
 */
export function createNymFetch(tunnel: Tunnel, options: NymFetchOptions = {}): typeof globalThis.fetch {
  const timeoutMs = options.timeoutMs ?? ROUTED_TIMEOUT_MS;

  const routed = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "object" && "url" in input ? input.url : input;
    assertRoutable(url);
    const destination = destinationOf(url);

    const controller = new AbortController();
    // Not unref'd, for the same reason as the setup deadline: a routed call that never settles
    // must end in a timeout the caller can see, not in a process that quietly exits.
    const timer = setTimeout(
      () => controller.abort(new NymError("tunnel_not_ready", "The routed call timed out.")),
      timeoutMs,
    );

    const started = Date.now();
    try {
      // `redirect: "error"` because a redirected POST becomes a bodiless GET, which would drop a
      // signed body and arrive at the gate as an unsigned request.
      const response = await tunnel.fetch(input, {
        ...init,
        redirect: init?.redirect ?? "error",
        signal: controller.signal,
      });
      options.onFlow?.({ destination, route: "nym", ms: Date.now() - started, ok: true });
      return response;
    } catch (error) {
      options.onFlow?.({ destination, route: "nym", ms: Date.now() - started, ok: false });
      // The destination is attached; the error's own message is not passed on, because a driver
      // error can quote the request.
      if (error instanceof NymError) throw error;
      throw new NymError(
        "tunnel_not_ready",
        `The routed request to ${destination} ${TIMED_OUT.test(messageOf(error)) ? "timed out inside the mixnet" : "failed"}. It was not repeated.`,
        destination,
      );
    } finally {
      clearTimeout(timer);
    }
  };

  return routed as typeof globalThis.fetch;
}
