import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNymError } from "../src/errors.ts";
import { DNS_TIMEOUT_MS, EXIT_CHECK_MS, EXIT_TRIES, SLOW_LINK, createTunnel } from "../src/tunnel.ts";
import type { MixDriver, SetupOptions, SetupStage } from "../src/tunnel.ts";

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

/*
 * Seen twice against the real mixnet in 24 tunnels: setup finishes, packets go out and not one comes back. The library
 * notices after 100 seconds and then cannot build another tunnel in the same page.
 */
describe("an exit that sends nothing back", () => {
  const silence = (): Promise<unknown> => new Promise(() => {});

  /** A driver whose exits answer or not, in the order given, and which can be restarted like the web build. */
  function exits(answers: readonly (() => Promise<unknown>)[], canRestart = true) {
    const log: string[] = [];
    let built = 0;
    const driver = fakeDriver({
      async setupMixTunnel() {
        built += 1;
        log.push(`setup ${built}`);
      },
      lookUp: (hostname) => {
        log.push(`look up ${hostname}`);
        return (answers[built - 1] ?? silence)();
      },
    });
    if (canRestart) driver.restart = () => void log.push("restart");
    return { driver, log };
  }

  async function settle(ready: Promise<void>, ms: number): Promise<unknown> {
    const outcome = ready.then(
      () => "ready",
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(ms);
    return outcome;
  }

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("is dropped, and another is used in its place", async () => {
    const { driver, log } = exits([silence, async () => "203.0.113.7"]);
    const stages: SetupStage[] = [];
    const tunnel = createTunnel({ driver, checkHost: "gate.example.com", onStage: (stage) => stages.push(stage) });

    expect(await settle(tunnel.ready(), EXIT_CHECK_MS)).toBe("ready");

    expect(log).toEqual(["setup 1", "look up gate.example.com", "restart", "setup 2", "look up gate.example.com"]);
    expect(stages).toEqual([
      { step: "building", exit: 1 },
      { step: "checking", exit: 1 },
      { step: "building", exit: 2 },
      { step: "checking", exit: 2 },
    ]);
  });

  it("is never called ready, and nothing is sent through it", async () => {
    const mixFetch = vi.fn(async () => new Response("routed"));
    const { driver } = exits([]);
    driver.mixFetch = mixFetch;
    const tunnel = createTunnel({ driver, checkHost: "gate.example.com" });

    const sent = tunnel.fetch("https://gate.example.com/rpc").then(
      () => "sent",
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(EXIT_CHECK_MS - 1);
    expect(tunnel.state()).toBe("connecting");
    await vi.advanceTimersByTimeAsync(EXIT_CHECK_MS * EXIT_TRIES);

    expect(await sent).toSatisfy((error: unknown) => isNymError(error, "exit_silent"));
    expect(tunnel.state()).toBe("failed");
    expect(mixFetch).not.toHaveBeenCalled();
  });

  it("stops after a few, says the connection may be the reason, and leaves a clean start for the next try", async () => {
    const { driver, log } = exits([silence, silence, async () => "203.0.113.7"]);
    const tunnel = createTunnel({ driver, checkHost: "gate.example.com" });

    const error = await settle(tunnel.ready(), EXIT_CHECK_MS * EXIT_TRIES);
    expect((error as Error).message).toMatch(/^2 exit gateways in a row .*too slow.* No request was sent\.$/);
    expect(log.at(-1)).toBe("restart");

    expect(await settle(tunnel.ready(), 0)).toBe("ready");
    expect(log.filter((line) => line.startsWith("setup"))).toHaveLength(3);
  });

  // Node's build of the library cannot be started twice, so there is no second exit to try.
  it("is reported after one try where the driver cannot restart", async () => {
    const { driver, log } = exits([silence, async () => "203.0.113.7"], false);
    const error = await settle(createTunnel({ driver, checkHost: "gate.example.com" }).ready(), EXIT_CHECK_MS);
    expect(isNymError(error, "exit_silent")).toBe(true);
    expect(log).toEqual(["setup 1", "look up gate.example.com"]);
  });

  // A name that does not exist is an answer, and so is a refusal: the exit passed it on.
  it("is not confused with an exit that says no", async () => {
    const { driver, log } = exits([() => Promise.reject(new Error("no such name"))]);
    expect(await settle(createTunnel({ driver, checkHost: "nowhere.example.com" }).ready(), 0)).toBe("ready");
    expect(log).toHaveLength(2);
  });

  it("is not looked for unless a host to ask about is given", async () => {
    const { driver, log } = exits([silence]);
    expect(await settle(createTunnel({ driver }).ready(), 0)).toBe("ready");
    expect(log).toEqual(["setup 1"]);
  });

  // On a clogged line the library's own goodbye would wait behind the queue, and it leaves nothing to start again.
  it("can be left behind for a new tunnel, without a reload", async () => {
    const { driver, log } = exits([async () => "203.0.113.7", async () => "203.0.113.7"]);
    driver.disconnectMixTunnel = () => silence() as Promise<void>;
    const first = createTunnel({ driver, checkHost: "gate.example.com" });
    await settle(first.ready(), 0);
    await first.disconnect();
    expect(first.state()).toBe("shutdown");
    expect(log.at(-1)).toBe("restart");
    expect(await settle(createTunnel({ driver, checkHost: "gate.example.com" }).ready(), 0)).toBe("ready");
  });

  // The library takes one setup per start, failed ones included.
  it("clears away a setup that failed, so that trying again can work", async () => {
    const restart = vi.fn();
    const driver = fakeDriver({ restart, setupMixTunnel: () => Promise.reject(new Error("no gateway answered")) });
    await settle(createTunnel({ driver, checkHost: "gate.example.com" }).ready(), 0);
    expect(restart).toHaveBeenCalledTimes(1);
  });
});
