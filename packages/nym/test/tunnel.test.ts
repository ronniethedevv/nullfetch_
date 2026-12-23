import { describe, expect, it, vi } from "vitest";
import { isNymError } from "../src/errors.ts";
import { DNS_TIMEOUT_MS, SLOW_LINK, createTunnel } from "../src/tunnel.ts";
import type { MixDriver, SetupOptions } from "../src/tunnel.ts";

function fakeDriver(overrides: Partial<MixDriver> = {}): MixDriver & { setups: number } {
  const driver = {
    setups: 0,
    async setupMixTunnel() {
      driver.setups += 1;
    },
    async mixFetch() {
      return new Response("routed");
    },
    async disconnectMixTunnel() {},
    ...overrides,
  };
  return driver as MixDriver & { setups: number };
}

describe("the tunnel", () => {
  // A second `setupMixTunnel` call rejects, so the promise has to be shared rather than the call
  // repeated.
  it("sets up once, however many callers are waiting", async () => {
    const driver = fakeDriver();
    const tunnel = createTunnel({ driver });

    await Promise.all([tunnel.ready(), tunnel.ready(), tunnel.ready()]);
    await tunnel.ready();

    expect(driver.setups).toBe(1);
    expect(tunnel.state()).toBe("ready");
  });

  // A cached rejection would hand every later call the first failure's error, leaving a process
  // unable to recover from one bad gateway.
  // The library's own eight seconds a server runs out on a slow link, and then nothing can be found.
  it("gives a name lookup longer than the library does, unless told otherwise", async () => {
    const seen: unknown[] = [];
    const recording = fakeDriver({ setupMixTunnel: async (options) => void seen.push(options) });
    await createTunnel({ driver: recording }).ready();
    await createTunnel({ driver: recording, setup: { dnsTimeoutMs: 5_000 } }).ready();
    expect(seen).toMatchObject([{ dnsTimeoutMs: DNS_TIMEOUT_MS }, { dnsTimeoutMs: 5_000 }]);
    expect(DNS_TIMEOUT_MS).toBeGreaterThan(8_000);
  });

  // The library keeps its identity and its gateway under one fixed name unless told otherwise.
  it("gives every connection an identity of its own", async () => {
    const ids: unknown[] = [];
    const recording = fakeDriver({ setupMixTunnel: async (options) => void ids.push(options?.clientId) });
    await createTunnel({ driver: recording }).ready();
    await createTunnel({ driver: recording }).ready();
    expect(ids[0]).toMatch(/^nullfetch-/);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it("sends all of the cover traffic unless a caller asks for less, and then keeps the slower part", async () => {
    const seen: Array<SetupOptions | undefined> = [];
    const recording = fakeDriver({ setupMixTunnel: async (options) => void seen.push(options) });
    await createTunnel({ driver: recording }).ready();
    await createTunnel({ driver: recording, setup: SLOW_LINK }).ready();
    expect(seen[0]?.disablePoissonTraffic).toBeUndefined();
    expect(seen[0]?.disableCoverTraffic).toBeUndefined();
    expect(seen[1]?.disablePoissonTraffic).toBe(true);
    expect(seen[1]?.disableCoverTraffic).toBeUndefined();
  });

  it("clears the memoized promise on failure, so the next attempt is a real one", async () => {
    let attempt = 0;
    const driver = fakeDriver({
      async setupMixTunnel() {
        attempt += 1;
        if (attempt === 1) throw new Error("no gateway answered");
      },
    });
    const tunnel = createTunnel({ driver });

    await expect(tunnel.ready()).rejects.toThrow(/did not come up/);
    expect(tunnel.state()).toBe("failed");

    await tunnel.ready();

    expect(attempt).toBe(2);
    expect(tunnel.state()).toBe("ready");
  });

  it("fails closed when setup never finishes", async () => {
    vi.useFakeTimers();
    try {
      const tunnel = createTunnel({
        driver: fakeDriver({ setupMixTunnel: () => new Promise<void>(() => {}) }),
        timeoutMs: 1_000,
      });

      const ready = tunnel.ready();
      const assertion = expect(ready).rejects.toThrow(/Nothing was sent/);
      await vi.advanceTimersByTimeAsync(1_100);
      await assertion;

      expect(tunnel.state()).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });

  // Observed against the real mixnet: when setup hangs, `getTunnelState()` keeps reporting `connecting` for the life of the
  // process. The promise is the only honest source.
  it("never reports ready on a tunnel that did not come up", async () => {
    const tunnel = createTunnel({
      driver: fakeDriver({
        async setupMixTunnel() {
          throw new Error("task_panicked");
        },
      }),
    });

    await expect(tunnel.ready()).rejects.toThrow();

    expect(tunnel.state()).not.toBe("ready");
  });

  it("will not send through a tunnel that failed to come up", async () => {
    const mixFetch = vi.fn(async () => new Response("routed"));
    const tunnel = createTunnel({
      driver: fakeDriver({
        mixFetch,
        async setupMixTunnel() {
          throw new Error("no gateway answered");
        },
      }),
    });

    await expect(tunnel.fetch("https://gate.example.com/rpc")).rejects.toThrow(/did not come up/);
    expect(mixFetch.mock.calls.length).toBe(0);
  });

  it("waits for setup rather than making the caller do it", async () => {
    const driver = fakeDriver();
    const tunnel = createTunnel({ driver });

    const response = await tunnel.fetch("https://gate.example.com/rpc");

    expect(await response.text()).toBe("routed");
    expect(driver.setups).toBe(1);
  });

  it("refuses to route after it has been disconnected", async () => {
    const tunnel = createTunnel({ driver: fakeDriver() });
    await tunnel.ready();
    await tunnel.disconnect();

    await expect(tunnel.fetch("https://gate.example.com/rpc")).rejects.toSatisfy((error: unknown) =>
      isNymError(error, "tunnel_closed"),
    );
    expect(tunnel.state()).toBe("shutdown");
  });

  it("records how long setup took, for the report", async () => {
    let clock = 1_000;
    const tunnel = createTunnel({ driver: fakeDriver(), now: () => (clock += 500) });

    await tunnel.ready();

    expect(tunnel.setupMs()).toBe(500);
  });
});
