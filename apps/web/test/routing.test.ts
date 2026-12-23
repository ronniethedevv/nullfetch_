import { beforeEach, describe, expect, it, vi } from "vitest";
import { NymError } from "../../../packages/nym/src/errors.ts";
import { createRoutingStore } from "../src/lib/routing.ts";
import type { LeakGuardTarget } from "../../../packages/nym/src/guard.ts";
import type { Tunnel, TunnelStateName } from "../../../packages/nym/src/tunnel.ts";

const RPC = "https://rpc.example.com";

/**
 * A tunnel that never touches a mixnet.
 *
 * It models the one behaviour of the real tunnel the store depends on: `ready()` hands back the
 * same promise until that promise fails, and a later call after a failure starts a fresh attempt.
 * A fake that memoized forever would make the retry test pass against a store that cannot retry.
 */
function fakeTunnel() {
  let settle: { resolve: () => void; reject: (error: unknown) => void } | undefined;
  let promise: Promise<void> | undefined;
  let failed = false;
  const served: string[] = [];
  let state: TunnelStateName = "connecting";
  const disconnect = vi.fn(async () => undefined);

  function attempt(): Promise<void> {
    if (promise === undefined || failed) {
      failed = false;
      promise = new Promise<void>((resolve, reject) => {
        settle = { resolve, reject };
      });
    }
    return promise;
  }

  const tunnel: Tunnel = {
    ready: attempt,
    fetch: async (input) => {
      served.push(typeof input === "object" && "url" in input ? input.url : String(input));
      return new Response("{}", { status: 200 });
    },
    state: () => state,
    setupMs: () => (state === "ready" ? 4200 : undefined),
    disconnect,
  };

  return {
    tunnel,
    served,
    disconnect,
    succeed() {
      state = "ready";
      settle?.resolve();
    },
    fail(message = "no gateway answered") {
      state = "failed";
      failed = true;
      settle?.reject(new NymError("tunnel_not_ready", message));
    },
  };
}

function fakeTarget(): LeakGuardTarget & { original: typeof globalThis.fetch } {
  const original = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof globalThis.fetch;
  return { fetch: original, original };
}

describe("the routing store", () => {
  let target: ReturnType<typeof fakeTarget>;
  let tunnel: ReturnType<typeof fakeTunnel>;
  let direct: ReturnType<typeof vi.fn>;
  let built: ReturnType<typeof vi.fn>;

  function store() {
    built = vi.fn(() => tunnel.tunnel);
    return createRoutingStore({
      rpcUrl: RPC,
      createTunnel: built as unknown as () => Tunnel,
      guardTarget: target,
      directFetch: direct as unknown as typeof globalThis.fetch,
    });
  }

  beforeEach(() => {
    target = fakeTarget();
    tunnel = fakeTunnel();
    direct = vi.fn(async () => new Response("{}", { status: 200 }));
  });

  it("starts off, and reads go direct", async () => {
    const routing = store();
    expect(routing.snapshot().state).toBe("off");
    await routing.fetch(RPC);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(tunnel.served).toEqual([]);
  });

  it("routes every read once the tunnel is up, and never the direct fetch", async () => {
    const routing = store();
    routing.enable();
    expect(routing.snapshot().state).toBe("connecting");

    const pending = routing.fetch(RPC);
    tunnel.succeed();
    await pending;

    expect(routing.snapshot().state).toBe("ready");
    expect(routing.snapshot().setupMs).toBe(4200);
    expect(tunnel.served).toEqual([RPC]);
    expect(direct).not.toHaveBeenCalled();
  });

  it("holds a read that arrives during setup rather than sending it direct", async () => {
    const routing = store();
    routing.enable();

    let settled = false;
    const pending = routing.fetch(RPC).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(direct).not.toHaveBeenCalled();

    tunnel.succeed();
    await pending;
    expect(settled).toBe(true);
  });

  it("fails a read rather than falling back when the tunnel is down", async () => {
    const routing = store();
    routing.enable();
    tunnel.fail("gateway client error (EXaGhVN2rKahb2GPn6xZzWeLr3LnrSCYBKr1iJJNpVMw)");
    await Promise.resolve();
    await Promise.resolve();

    expect(routing.snapshot().state).toBe("failed");
    // Written for a person, and not the driver's own text: that quotes the gateway it tried and
    // tells a reader nothing they can act on.
    expect(routing.snapshot().reason).toContain("The tunnel did not come up");
    expect(routing.snapshot().reason).not.toContain("EXaGhVN2rKahb2GPn6xZzWeLr3LnrSCYBKr1iJJNpVMw");
    await expect(routing.fetch(RPC)).rejects.toBeInstanceOf(NymError);
    expect(direct).not.toHaveBeenCalled();
    expect(tunnel.served).toEqual([]);
  });

  it("retries a failed tunnel instead of replaying its error", async () => {
    const routing = store();
    routing.enable();
    tunnel.fail();
    await Promise.resolve();
    await Promise.resolve();
    expect(routing.snapshot().state).toBe("failed");

    routing.retry();
    expect(routing.snapshot().state).toBe("connecting");
    expect(routing.snapshot().reason).toBeUndefined();

    tunnel.succeed();
    await Promise.resolve();
    await Promise.resolve();
    expect(routing.snapshot().state).toBe("ready");
  });

  it("builds the page's tunnel for a slow link only when asked, and says when it can no longer change", async () => {
    const asked: boolean[] = [];
    const routing = createRoutingStore({
      rpcUrl: RPC,
      createTunnel: (slowLink) => {
        asked.push(slowLink);
        return tunnel.tunnel;
      },
      guardTarget: target,
      directFetch: direct as unknown as typeof globalThis.fetch,
    });
    expect(routing.snapshot().tunnelMade).toBe(false);
    routing.enable(true);
    expect(routing.snapshot().tunnelMade).toBe(true);
    routing.disable();
    expect(routing.snapshot().tunnelMade).toBe(true);
    routing.enable();
    expect(asked).toEqual([true]);
    routing.disable();
  });

  it("counts routed reads and reports the median", async () => {
    const routing = store();
    routing.enable();
    tunnel.succeed();
    await routing.fetch(RPC);
    await routing.fetch(RPC);

    expect(routing.snapshot().routedReads).toBe(2);
    expect(routing.snapshot().medianMs).toBeTypeOf("number");
  });

  it("refuses a direct request to the RPC host while it is on, and says so", async () => {
    const routing = store();
    routing.enable();
    tunnel.succeed();

    // The guard's fetch is async, so a refusal arrives as a rejection rather than a throw.
    await expect(target.fetch(RPC)).rejects.toBeInstanceOf(NymError);
    expect(routing.snapshot().refused).toEqual([]);
    routing.refresh();
    expect(routing.snapshot().refused).toEqual(["rpc.example.com"]);
  });

  it("leaves other hosts alone", async () => {
    const routing = store();
    routing.enable();
    await target.fetch("https://relayer.example.com/keyurl");
    routing.refresh();
    expect(routing.snapshot().refused).toEqual([]);
  });

  it("puts the page's fetch back and goes direct again when switched off", async () => {
    const routing = store();
    routing.enable();
    tunnel.succeed();
    await routing.fetch(RPC);

    routing.disable();
    expect(target.fetch).toBe(target.original);
    expect(routing.snapshot()).toEqual({ state: "off", routedReads: 0, refused: [], tunnelMade: true });

    await routing.fetch(RPC);
    expect(direct).toHaveBeenCalledTimes(1);
  });

  // `disconnectMixTunnel` leaves Nym's wasm unusable until the page reloads, so a store that tore
  // the tunnel down on every switch-off would route once per page and never again.
  it("leaves the tunnel up when switched off, and reuses it when switched back on", async () => {
    const routing = store();
    routing.enable();
    tunnel.succeed();
    await routing.fetch(RPC);

    routing.disable();
    expect(tunnel.disconnect).not.toHaveBeenCalled();

    routing.enable();
    await Promise.resolve();
    expect(built).toHaveBeenCalledTimes(1);
    expect(routing.snapshot().state).toBe("ready");

    await routing.fetch(RPC);
    expect(tunnel.served).toHaveLength(2);
    expect(direct).not.toHaveBeenCalled();
  });

  it("refuses to offer routing for an endpoint Nym's exit policy cannot carry", () => {
    const routing = createRoutingStore({
      rpcUrl: "http://127.0.0.1:8545",
      createTunnel: () => tunnel.tunnel,
      guardTarget: target,
      directFetch: direct as unknown as typeof globalThis.fetch,
    });
    expect(routing.routable).toBe(false);

    routing.enable();
    expect(routing.snapshot().state).toBe("failed");
    expect(routing.snapshot().reason).toContain("443");
    // Nothing was wrapped, because nothing was going to be routed.
    expect(target.fetch).toBe(target.original);
  });

  it("gives a new snapshot object on every change and the same one in between", () => {
    const routing = store();
    const seen: unknown[] = [];
    routing.subscribe(() => seen.push(routing.snapshot()));

    const before = routing.snapshot();
    expect(routing.snapshot()).toBe(before);

    routing.enable();
    expect(routing.snapshot()).not.toBe(before);
    expect(seen.length).toBeGreaterThan(0);
  });
});
