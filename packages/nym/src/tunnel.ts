import { NymError } from "./errors.ts";
import { dropOldIdentities, newClientId } from "./identity.ts";

/** Nym's tunnel states, as `@nymproject/mix-tunnel` reports them. */
export type TunnelStateName = "connecting" | "ready" | "shutting_down" | "shutdown" | "failed";

export interface SetupOptions {
  preferredGateway?: string;
  preferredIpr?: string;
  /** The name the client's identity is kept under. A new one for every connection unless set. */
  clientId?: string;
  connectTimeoutMs?: number;
  /** How long each of the three DNS servers gets to answer. Defaults to `DNS_TIMEOUT_MS`. */
  dnsTimeoutMs?: number;
  /** Cover traffic and Poisson timing are on by default and should stay on. See `SLOW_LINK` for the exception. */
  disableCoverTraffic?: boolean;
  disablePoissonTraffic?: boolean;
  debug?: boolean;
}

/**
 * What this package needs from `@nymproject/mix-fetch`.
 *
 * Structural, so the tests drive the whole package with a fake and never load the wasm, and so a
 * version bump that changes anything else cannot break the unit suite silently.
 */
export interface MixDriver {
  setupMixTunnel(options?: SetupOptions): Promise<void>;
  mixFetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  disconnectMixTunnel(): Promise<void>;
}

export interface Tunnel {
  /**
   * Resolves once the tunnel is up, rejects if setup failed.
   *
   * This promise is the only source of tunnel state. Observed against the real mixnet: when setup hangs,
   * `getTunnelState()` keeps reporting `connecting` and never reaches `failed`, so anything gated
   * on it shows a healthy tunnel for as long as the process runs.
   */
  ready(): Promise<void>;
  /** Routed fetch. Throws rather than send directly, whatever has gone wrong. */
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  /** `connecting` before the first `ready()`, then what actually happened. */
  state(): TunnelStateName;
  /** Milliseconds the tunnel took to come up, once it has. */
  setupMs(): number | undefined;
  disconnect(): Promise<void>;
}

export interface TunnelOptions {
  /** Defaults to `@nymproject/mix-fetch`, imported on first use. */
  driver?: MixDriver;
  setup?: SetupOptions;
  /** Milliseconds. Defaults to 60,000: Nym's own figure for setup is 4 to 30 seconds. */
  timeoutMs?: number;
  now?: () => number;
}

/** How long a routed call waits by default. The first request to a host can take seconds. */
export const ROUTED_TIMEOUT_MS = 60_000;
/**
 * How long one DNS server is given to answer a lookup inside the tunnel.
 *
 * The library's own limit is 8 seconds for each of three servers, set to fit a lookup measured at 7. On a slower link
 * all three run out, and the first request to a host fails after 24 seconds without having left for it.
 */
export const DNS_TIMEOUT_MS = 20_000;
/**
 * Setup for a connection that cannot carry the filler, chosen by a person and never by this code.
 *
 * With everything on, the client sends a packet at a steady rate whether or not there is anything to say, about a
 * megabit a second of upload. That hides from someone watching the line when a real request goes out. On a link with
 * less than that to give, the packets queue up and real requests wait behind them until they time out. This stops the
 * steady stream and keeps the slower one of cover messages. What the seller and the exit see is unchanged.
 */
export const SLOW_LINK: SetupOptions = { disablePoissonTraffic: true };
/** How long tunnel setup is given before it is called a failure. */
export const SETUP_TIMEOUT_MS = 60_000;

/**
 * One tunnel per process or page.
 *
 * The setup promise is memoized so that concurrent callers share one attempt and `setupMs` is
 * measured once. The driver tolerates a second call on its own: `@nymproject/mix-tunnel` 0.3.7
 * documents `setupMixTunnel` as "idempotent; safe to call from multiple feature packages", and
 * holds its own module-level promise.
 *
 * It is cleared on failure, because a cached rejection would hand every later attempt the first
 * attempt's error and leave the process unable to recover from one bad gateway.
 */
export function createTunnel(options: TunnelOptions = {}): Tunnel {
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? SETUP_TIMEOUT_MS;

  let setup: Promise<void> | undefined;
  let state: TunnelStateName = "connecting";
  let setupMs: number | undefined;
  let driver: MixDriver | undefined = options.driver;

  async function load(): Promise<MixDriver> {
    if (driver !== undefined) return driver;
    // Imported here rather than at module load: the package pulls in a wasm bundle, and a CLI
    // running in direct mode should not pay for it.
    const module = (await import("@nymproject/mix-fetch")) as unknown as MixDriver;
    driver = module;
    return module;
  }

  async function connect(): Promise<void> {
    const started = now();
    const mix = await load();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new NymError(
              "tunnel_setup_failed",
              `The tunnel did not come up within ${Math.round(timeoutMs / 1000)}s. Nothing was sent.`,
            ),
          ),
        timeoutMs,
      );
      // Deliberately not unref'd. The tunnel's own worker does not always hold the event loop
      // open, and with an unref'd timer a CLI exits silently mid-setup instead of failing with a
      // reason: observed here, where the process ended after the entry gateway's websocket opened.
    });

    try {
      await dropOldIdentities(globalThis.indexedDB);
      const setupOptions = { dnsTimeoutMs: DNS_TIMEOUT_MS, clientId: newClientId(), ...options.setup };
      await Promise.race([mix.setupMixTunnel(setupOptions), deadline]);
      state = "ready";
      setupMs = now() - started;
    } catch (error) {
      state = "failed";
      throw error instanceof NymError
        ? error
        : new NymError("tunnel_setup_failed", `The tunnel did not come up: ${messageOf(error)}. Nothing was sent.`);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async function ready(): Promise<void> {
    if (state === "shutdown" || state === "shutting_down") {
      throw new NymError("tunnel_closed", "The tunnel has been disconnected, so nothing can be routed through it.");
    }
    if (setup === undefined) {
      setup = connect().catch((error: unknown) => {
        // Cleared, so the next attempt is a real one. A cached rejection would hand every later
        // call the first failure's error for the life of the process.
        setup = undefined;
        throw error;
      });
    }
    return setup;
  }

  return {
    ready,
    state: () => state,
    setupMs: () => setupMs,
    async fetch(input, init) {
      await ready();
      if (state !== "ready") {
        throw new NymError("tunnel_not_ready", "The tunnel is not ready, so the request was not sent.");
      }
      const mix = await load();
      return mix.mixFetch(input, init);
    },
    /**
     * Shuts the driver down, for good.
     *
     * `@nymproject/mix-tunnel` 0.3.7 says of `disconnectMixTunnel`: "after this, the WASM is
     * unusable until page reload". There is no reconnect. `state` stays `shutdown` so that every
     * later `ready` fails with `tunnel_closed` rather than appearing to build a second tunnel. Call
     * it when the process is ending, not to pause routing.
     */
    async disconnect() {
      if (state === "shutdown") return;
      state = "shutting_down";
      try {
        if (driver !== undefined && setup !== undefined) await driver.disconnectMixTunnel();
      } finally {
        state = "shutdown";
        setup = undefined;
      }
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
