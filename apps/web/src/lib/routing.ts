import { NymError, isNymError } from "../../../../packages/nym/src/errors.ts";
// Imported file by file rather than through `@nullfetch/nym`, whose index re-exports the Node
// bypass detector: that pulls `node:diagnostics_channel` into a browser bundle.
import { createNymFetch } from "../../../../packages/nym/src/fetch.ts";
import { installLeakGuard } from "../../../../packages/nym/src/guard.ts";
import { isRoutable } from "../../../../packages/nym/src/routable.ts";
import { SLOW_LINK, createTunnel as createRealTunnel } from "../../../../packages/nym/src/tunnel.ts";
import type { LeakGuard, LeakGuardTarget } from "../../../../packages/nym/src/guard.ts";
import type { Tunnel } from "../../../../packages/nym/src/tunnel.ts";

/**
 * Private routing for the buyer app.
 *
 * One switch, off by default. While it is on, every chain read this app makes goes through the
 * mixnet, and the leak guard refuses a direct request to the RPC host: I12 says routed means
 * routed, so a tunnel that is not up makes reads fail rather than quietly go direct. Two things
 * are deliberately not routed and the screen says so: transactions you approve in a wallet, which
 * use the wallet's own connection, and Zama's relayer, which is a different host.
 *
 * The state lives outside React so that one tunnel serves the whole page, whatever mounts and
 * unmounts, and so that the transport can reach it: wagmi builds its transport once at module
 * load, and the only thing that can change per request is the fetch it was given.
 */
export type RoutingState = "off" | "connecting" | "ready" | "failed";

export interface RoutingSnapshot {
  readonly state: RoutingState;
  /** Why the tunnel is not up, in words the card can show. */
  readonly reason?: string;
  /** How long the tunnel took to come up. */
  readonly setupMs?: number;
  /** Reads that went through the mixnet since the switch was turned on. */
  readonly routedReads: number;
  /** The median routed read, which is the honest answer to "how much slower?". */
  readonly medianMs?: number;
  /**
   * Hosts a direct request was refused for while the switch was on.
   *
   * Not empty means something in the page tried to reach the RPC around the tunnel. Nothing was
   * sent, and the card says so rather than hiding it: a switch that claims to route everything
   * while something slips past is the one failure this feature cannot have.
   */
  readonly refused: readonly string[];
  /** The page has its one tunnel, so how it was set up can no longer change without a reload. */
  readonly tunnelMade: boolean;
}

export interface RoutingStoreOptions {
  /** The endpoint whose reads are routed. Its host is the only one the guard protects. */
  rpcUrl: string;
  /** Replaced in tests, where there is no mixnet. */
  createTunnel?: (slowLink: boolean) => Tunnel;
  /** Where the guard is installed. `window` in a page, a fake in tests. */
  guardTarget?: LeakGuardTarget;
  /** The fetch used while the switch is off. */
  directFetch?: typeof globalThis.fetch;
}

export interface RoutingStore {
  /**
   * Whether this endpoint can be routed at all.
   *
   * Nym's exit policy accepts HTTPS on 443, so a local or plain-HTTP RPC cannot be, and the switch
   * is offered as unavailable rather than as something that will fail when pressed.
   */
  readonly routable: boolean;
  readonly host: string;
  subscribe(listener: () => void): () => void;
  snapshot(): RoutingSnapshot;
  /** `slowLink` counts only when this builds the page's tunnel, which is the first time. */
  enable(slowLink?: boolean): void;
  retry(): void;
  disable(): void;
  /** Re-reads the guard's refusal list, which the guard itself does not announce. */
  refresh(): void;
  /** The app's fetch: direct while off, routed while on, never both. */
  fetch: typeof globalThis.fetch;
}

export function createRoutingStore(options: RoutingStoreOptions): RoutingStore {
  const routable = isRoutable(options.rpcUrl);
  const host = hostOf(options.rpcUrl);
  const makeTunnel =
    options.createTunnel ??
    ((slowLink) => createRealTunnel({ checkHost: host, ...(slowLink ? { setup: SLOW_LINK } : {}) }));
  const direct = options.directFetch ?? ((input, init) => globalThis.fetch(input, init));

  const listeners = new Set<() => void>();
  let state: RoutingState = "off";
  let reason: string | undefined;
  let setupMs: number | undefined;
  let refused: readonly string[] = [];
  let times: number[] = [];
  let snapshot: RoutingSnapshot = { state: "off", routedReads: 0, refused: [], tunnelMade: false };
  let tunnel: Tunnel | undefined;
  let guard: LeakGuard | undefined;
  let routed: typeof globalThis.fetch | undefined;

  /**
   * Rebuilds the snapshot and tells React.
   *
   * A new object every time, because `useSyncExternalStore` compares by identity, and never on
   * read, because a snapshot built on read would be a new object on every render and loop.
   */
  function publish(): void {
    const next: {
      state: RoutingState;
      routedReads: number;
      refused: readonly string[];
      reason?: string;
      setupMs?: number;
      medianMs?: number;
      tunnelMade: boolean;
    } = { state, routedReads: times.length, refused, tunnelMade: tunnel !== undefined };
    if (reason !== undefined) next.reason = reason;
    if (setupMs !== undefined) next.setupMs = setupMs;
    const middle = median(times);
    if (middle !== undefined) next.medianMs = middle;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function connect(): void {
    const current = tunnel;
    if (current === undefined) return;
    current.ready().then(
      () => {
        if (tunnel !== current) return;
        state = "ready";
        reason = undefined;
        setupMs = current.setupMs();
        publish();
      },
      (error: unknown) => {
        if (tunnel !== current) return;
        state = "failed";
        reason = reasonOf(error);
        publish();
      },
    );
  }

  return {
    routable,
    host,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => snapshot,

    enable(slowLink = false) {
      if (state !== "off") return;
      if (!routable) {
        state = "failed";
        reason = `${host} cannot be routed. Nym's exit policy accepts HTTPS on port 443, and this endpoint is not that.`;
        publish();
        return;
      }
      // The guard goes on before the tunnel is asked for, so there is no window in which the
      // switch reads as on and a direct request would still go out.
      guard = installLeakGuard(options.guardTarget ?? (globalThis as unknown as LeakGuardTarget), {
        routedHosts: [host],
      });
      times = [];
      refused = [];
      reason = undefined;
      setupMs = undefined;
      // One tunnel per page, kept even while the switch is off. Nym's `disconnectMixTunnel` leaves
      // its wasm unusable until the page reloads, so building a new one per switch-on would work
      // once and fail every time after. Reusing it also makes a second switch-on instant, because
      // the setup promise inside it has already resolved.
      tunnel ??= makeTunnel(slowLink);
      routed = createNymFetch(tunnel, {
        onFlow: (flow) => {
          if (flow.ok) times.push(flow.ms);
          publish();
        },
      });
      state = "connecting";
      publish();
      connect();
    },

    retry() {
      if (state !== "failed" || tunnel === undefined) return;
      // `createTunnel` clears its memoized setup on failure, so asking again starts a new attempt
      // rather than replaying the first one's error.
      state = "connecting";
      reason = undefined;
      publish();
      connect();
    },

    disable() {
      guard?.release();
      guard = undefined;
      routed = undefined;
      times = [];
      refused = [];
      reason = undefined;
      setupMs = undefined;
      state = "off";
      publish();
      // The tunnel is deliberately left up. Nothing goes through it while the switch is off, since
      // `fetch` returns a direct request on `off` and `routed` is gone. Disconnecting instead would
      // be a one-way door: `@nymproject/mix-tunnel` 0.3.7 says of `disconnectMixTunnel` that "after
      // this, the WASM is unusable until page reload", so one off would cost the page its ability
      // to route at all.
    },

    refresh() {
      const blocked = guard?.blocked() ?? [];
      if (blocked.length === refused.length) return;
      refused = blocked;
      publish();
    },

    fetch: (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (state === "off") return direct(input, init);
      if (state === "failed" || routed === undefined || tunnel === undefined) {
        throw new NymError(
          "tunnel_not_ready",
          "Private routing is on and the tunnel is not up, so nothing was sent. Retry the tunnel, or turn private routing off.",
        );
      }
      // Waits while the tunnel is coming up rather than failing: a read that arrives during setup
      // should be slow, not lost.
      await tunnel.ready();
      return routed(input as RequestInfo, init);
    }) as typeof globalThis.fetch,
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * A tunnel failure, said in one sentence.
 *
 * The driver's own message is not shown. It arrives as something like "gateway selection error:
 * experienced an issue with internal client components", quotes the identity key of whichever
 * gateway it tried, and tells a person nothing they can act on. It goes to the console instead,
 * where someone debugging can still read it.
 */
function reasonOf(error: unknown): string {
  console.warn("nullfetch: the Nym tunnel did not come up", error);
  if (isNymError(error, "not_routable")) {
    return "This endpoint cannot be routed. Nym's exit policy accepts HTTPS on port 443, and this is not that.";
  }
  if (isNymError(error, "tunnel_closed")) {
    // Nothing in the app disconnects, for the reason given in `disable`, so this is reachable only
    // if something else shut the driver down. Switching off and on cannot undo it.
    return "The tunnel has been shut down. Nym's client cannot be started again in a page that has closed it, so reload the page to route again.";
  }
  // Written in this repository rather than by the driver, so it can be shown as it is.
  if (isNymError(error, "exit_silent")) return error.message;
  return "The tunnel did not come up. Building one picks an entry gateway and a route through the mixnet, and any step of that can fail or run out of time. Nothing was sent.";
}
