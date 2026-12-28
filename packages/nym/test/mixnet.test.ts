import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NymError, isNymError, mixnetProblem } from "../src/errors.ts";
import { openMixnet } from "../src/mixnet.ts";
import type { MixnetOptions } from "../src/mixnet.ts";
import { SLOW_LINK } from "../src/tunnel.ts";
import type { MixDriver, SetupOptions } from "../src/tunnel.ts";

const SELLER = "https://gate.example.com";
const MINUTE = 60_000;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Every client that was started, with what it was asked for. */
function clients(answer: (url: string, client: number) => Promise<Response> | Response = () => new Response("ok")) {
  const started: { setups: (SetupOptions | undefined)[]; asked: string[]; stopped: boolean; dies: () => void }[] = [];
  let ready: Promise<void> = Promise.resolve();
  const driver = (onStopped: () => void): MixDriver => {
    const client = {
      setups: [] as (SetupOptions | undefined)[],
      asked: [] as string[],
      stopped: false,
      dies: onStopped,
    };
    const number = started.push(client);
    return {
      async setupMixTunnel(options) {
        client.setups.push(options);
        await ready;
      },
      async mixFetch(input) {
        client.asked.push(String(input));
        return answer(String(input), number);
      },
      async disconnectMixTunnel() {},
      lookUp: async () => undefined,
      restart: () => void (client.stopped = true),
    };
  };
  return { started, driver, slowly: (until: Promise<void>) => void (ready = until) };
}

const open = (driver: MixnetOptions["driver"], more: Partial<MixnetOptions> = {}) =>
  openMixnet({ checkHost: "rpc.example.com", ...(driver && { driver }), ...more });

describe("the mixnet for a program that stays open", () => {
  it("builds one tunnel, when something is first sent", async () => {
    const { started, driver } = clients();
    const mixnet = open(driver);
    expect(started).toHaveLength(0);

    await Promise.all([mixnet.fetch(`${SELLER}/a`), mixnet.fetch(`${SELLER}/b`)]);
    await mixnet.fetch(`${SELLER}/c`);

    expect(started).toHaveLength(1);
    expect(started[0]?.setups).toHaveLength(1);
    expect(started[0]?.asked).toEqual([`${SELLER}/a`, `${SELLER}/b`, `${SELLER}/c`]);
  });

  it("sends all of the filler unless the person at the machine asked for less", async () => {
    const { started, driver } = clients();
    await open(driver).fetch(SELLER);
    await open(driver, { slowLink: true }).fetch(SELLER);
    expect(started[0]?.setups[0]?.disablePoissonTraffic).toBeUndefined();
    expect(started[1]?.setups[0]).toMatchObject(SLOW_LINK);
  });

  it("does not start for an address that cannot be routed", async () => {
    const { started, driver } = clients();
    for (const url of ["http://gate.example.com/", "https://gate.example.com:8443/", "http://127.0.0.1:1/"]) {
      const error = await open(driver)
        .fetch(url)
        .catch((reason: unknown) => reason);
      expect(isNymError(error, "not_routable"), url).toBe(true);
    }
    expect(started).toHaveLength(0);
  });

  // Many agents give up on a tool after a minute, and would never hear why.
  it("says so when the tunnel takes too long, and goes on building it", async () => {
    let built = (): void => {};
    const { started, driver, slowly } = clients();
    slowly(new Promise((resolve) => (built = resolve)));
    const mixnet = open(driver, { readyMs: 5_000 });

    const first = mixnet.fetch(SELLER).catch((reason: unknown) => reason);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(isNymError(await first, "still_connecting")).toBe(true);
    expect(mixnetProblem(await first)).toMatch(/Nothing was sent\. Try again/);

    built();
    expect(await (await mixnet.fetch(SELLER)).text()).toBe("ok");
    expect(started).toHaveLength(1);
    expect(started[0]?.asked).toHaveLength(1);
  });

  it("replaces a tunnel that has gone silent, and not one that lost a single answer", async () => {
    const answers = ["lost", "ok", "lost", "lost", "ok"];
    const { started, driver } = clients(() => {
      if (answers.shift() === "ok") return new Response("ok");
      throw new Error("operation timed out");
    });
    const mixnet = open(driver);
    const send = () =>
      mixnet.fetch(SELLER).then(
        () => "ok",
        (error: Error) => error.message,
      );

    expect([await send(), await send(), await send()].filter((said) => said === "ok")).toHaveLength(1);
    expect(started).toHaveLength(1);
    expect(await send()).toMatch(/timed out inside the mixnet\. It was not repeated/);
    expect(started[0]?.stopped).toBe(true);
    expect(await send()).toBe("ok");
    expect(started).toHaveLength(2);
  });

  // A refused connection is an answer: the exit tried and said so.
  it("keeps a tunnel through which a seller cannot be reached", async () => {
    const { started, driver } = clients(() => {
      throw new Error("connection refused");
    });
    const mixnet = open(driver);
    for (let time = 0; time < 4; time += 1) await mixnet.fetch(SELLER).catch(() => {});
    expect(started).toHaveLength(1);
    expect(started[0]?.stopped).toBe(false);
  });

  it("builds another when the client ends by itself", async () => {
    const { started, driver } = clients();
    const mixnet = open(driver);
    await mixnet.fetch(SELLER);
    started[0]?.dies();
    await mixnet.fetch(SELLER);
    expect(started).toHaveLength(2);
  });

  // It sends filler for as long as it is up.
  it("shuts after ten minutes with nothing to send, and not while an answer is awaited", async () => {
    let answer = (): void => {};
    const { started, driver } = clients((url) =>
      url.endsWith("/slow")
        ? new Promise<Response>((resolve) => (answer = () => resolve(new Response("late"))))
        : new Response("ok"),
    );
    const mixnet = open(driver);
    await mixnet.fetch(SELLER);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    await mixnet.fetch(SELLER);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(started[0]?.stopped).toBe(false);

    const slow = mixnet.fetch(`${SELLER}/slow`);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(started[0]?.stopped).toBe(false);
    answer();
    await slow;

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(started[0]?.stopped).toBe(true);
    await mixnet.fetch(SELLER);
    expect(started).toHaveLength(2);
  });
});

describe("opening the way before a paid call", () => {
  const WAY = `${SELLER}/nf/whoami`;

  it("asks for something free first, and not again while the way is open", async () => {
    const { started, driver } = clients();
    const mixnet = open(driver);
    await mixnet.open(SELLER);
    await mixnet.open(SELLER);
    expect(started[0]?.asked).toEqual([WAY]);

    await mixnet.fetch(`${SELLER}/v1/a`);
    await vi.advanceTimersByTimeAsync(59_000);
    await mixnet.open(SELLER);
    expect(started[0]?.asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2_000);
    await mixnet.open(SELLER);
    expect(started[0]?.asked).toHaveLength(3);
  });

  it("asks again in a new tunnel", async () => {
    const { started, driver } = clients();
    const mixnet = open(driver);
    await mixnet.open(SELLER);
    mixnet.close();
    await mixnet.open(SELLER);
    expect(started.map(({ asked }) => asked)).toEqual([[WAY], [WAY]]);
  });
});

describe("what is said about the mixnet", () => {
  it("is found under other errors, and is not about a host, whose name can hold a key", () => {
    const under = (cause: Error) => new Error("the read failed", { cause: new Error("the request failed", { cause }) });
    expect(mixnetProblem(under(new NymError("exit_silent", "No exit answered.")))).toBe("No exit answered.");
    expect(mixnetProblem(under(new NymError("tunnel_not_ready", "to key.example.com", "key.example.com")))).toBe(
      undefined,
    );
    expect(mixnetProblem(under(new Error("socket")))).toBe(undefined);
  });
});
