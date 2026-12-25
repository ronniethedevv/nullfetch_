import { mkdtemp, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OverLimit, createGuard, inFolder, inMemory, openDayBook, readAmount } from "../src/limits.ts";
import type { Limits, Pages } from "../src/limits.ts";

const SELLER = "https://api.example.com";
const NOON = Date.UTC(2026, 11, 25, 12);

interface Priced {
  method: string;
  path: string;
  units: number;
}

/** A guard whose seller publishes these routes, at a price of 0.001 cUSDC. */
function guardWith(limits: Limits, routes: Priced[] | undefined = [{ method: "any", path: "/*", units: 1 }]) {
  const state = { routes: routes as Priced[] | undefined, asked: 0, now: NOON };
  const fetch = (async (url: string) => {
    expect(url).toBe(`${SELLER}/nf/info`);
    state.asked += 1;
    if (state.routes === undefined) throw new TypeError("fetch failed");
    return Response.json({ listing: { chainId: 97, vault: `0x${"1".repeat(40)}`, apiId: "3" }, routes: state.routes });
  }) as typeof globalThis.fetch;
  const guard = createGuard({ limits, days: openDayBook(inMemory()), fetch, now: () => state.now });
  const hold = (path = "/v1/a", method = "GET") => guard.hold({ origin: SELLER, method, path, pricePerCall: 1_000n });
  return { guard, hold, state };
}

describe("without a limit", () => {
  it("asks no one anything", async () => {
    const { guard, hold, state } = guardWith({});

    await (
      await hold()
    )(1);

    expect(state.asked).toBe(0);
    expect(await guard.describe()).toBeUndefined();
  });
});

describe("the most one call may cost", () => {
  const routes = [
    { method: "any", path: "/*", units: 1 },
    { method: "POST", path: "/v1/report", units: 20 },
  ];

  it("lets through what is at it and holds back what is over it", async () => {
    const { hold } = guardWith({ perCall: 20_000n }, routes);
    await expect(hold("/v1/report", "POST")).resolves.toBeTypeOf("function");

    const { hold: stricter } = guardWith({ perCall: 19_999n }, routes);
    await expect(stricter("/v1/report?day=1", "POST")).rejects.toThrow(
      "That call costs 0.02 cUSDC, and the most one call may cost here is 0.019999 cUSDC. Nothing was sent.",
    );
    await expect(stricter("/v1/a")).resolves.toBeTypeOf("function");
  });

  it("prices a call the way the seller will, however its path is spelled", async () => {
    const { hold } = guardWith({ perCall: 5_000n }, routes);

    for (const path of ["/v1/Report/", "/v1/x/../report", `${SELLER}/v1/report`]) {
      await expect(hold(path, "post"), path).rejects.toBeInstanceOf(OverLimit);
    }
  });

  it("sends nothing it cannot price", async () => {
    const silent = guardWith({ perCall: 5_000n }, undefined);
    silent.state.routes = undefined;
    await expect(silent.hold()).rejects.toThrow(/gives no price for that method and path/);
    // Down for a moment is not down for the next minute.
    silent.state.routes = routes;
    await expect(silent.hold()).resolves.toBeTypeOf("function");

    await expect(guardWith({ perCall: 5_000n }, []).hold()).rejects.toBeInstanceOf(OverLimit);
    const twoPrices = [routes[1] as Priced, { ...(routes[1] as Priced), units: 1 }];
    await expect(guardWith({ perCall: 5_000n }, twoPrices).hold("/v1/report", "POST")).rejects.toBeInstanceOf(
      OverLimit,
    );
    await expect(guardWith({ perCall: 5_000n }, [routes[1] as Priced]).hold("/v1/other")).rejects.toBeInstanceOf(
      OverLimit,
    );
  });

  it("leaves the seller's free pages alone", async () => {
    const { hold, state } = guardWith({ perCall: 1n });

    await expect(hold("/nf/info")).resolves.toBeTypeOf("function");
    expect(state.asked).toBe(0);
  });

  it("asks for prices once a minute, and goes by the new ones after that", async () => {
    const { hold, state } = guardWith({ perCall: 5_000n });
    await Promise.all([hold(), hold(), hold()]);
    expect(state.asked).toBe(1);

    state.routes = [{ method: "any", path: "/*", units: 6 }];
    state.now += 59_000;
    await expect(hold()).resolves.toBeTypeOf("function");
    state.now += 2_000;
    await expect(hold()).rejects.toThrow(/costs 0.006 cUSDC/);
    expect(state.asked).toBe(2);
  });

  it("stops calling a seller that charges more than one call may cost, whatever its list says", async () => {
    const { hold } = guardWith({ perCall: 5_000n });

    await (
      await hold()
    )(5);
    await (
      await hold()
    )(6);

    await expect(hold()).rejects.toThrow(
      `${SELLER} has charged 0.006 cUSDC for one call, and the limit here is 0.005 cUSDC.`,
    );
  });
});

describe("the most a day may cost", () => {
  it("counts what calls really cost", async () => {
    const { guard, hold, state } = guardWith({ perDay: 3_000n });

    await (
      await hold()
    )(1);
    await (
      await hold()
    )(0);
    // Listed at one and charged at two.
    await (
      await hold()
    )(2);

    expect(await guard.describe()).toBe(
      "The most that may be spent from here: 0.003 cUSDC a day, of which 0.003 cUSDC is used.",
    );
    await expect(hold()).rejects.toThrow(/would go over the limit of 0.003 cUSDC a day set here/);
    state.now = Date.UTC(2026, 11, 26);
    await expect(hold()).resolves.toBeTypeOf("function");
  });

  it("goes on counting a call whose cost never became known", async () => {
    const { hold } = guardWith({ perDay: 2_000n });
    await hold();
    await hold();

    await expect(hold()).rejects.toBeInstanceOf(OverLimit);
  });

  it("is not passed by calls made at the same moment", async () => {
    const { guard, hold } = guardWith({ perDay: 10_000n });

    const all = await Promise.allSettled(Array.from({ length: 50 }, () => hold()));

    expect(all.filter(({ status }) => status === "fulfilled")).toHaveLength(10);
    expect(await guard.describe()).toContain("0.01 cUSDC is used");
  });

  it("sends nothing when it cannot be kept", async () => {
    const broken: Pages = { add: () => Promise.reject(new Error("EROFS /home/me")), read: async () => [] };
    const guard = createGuard({
      limits: { perDay: 5_000n },
      days: openDayBook(broken),
      fetch: async () =>
        Response.json({
          listing: { chainId: 97, vault: `0x${"1".repeat(40)}`, apiId: "3" },
          routes: [{ method: "any", path: "/*", units: 1 }],
        }),
    });

    await expect(guard.hold({ origin: SELLER, method: "GET", path: "/", pricePerCall: 1n })).rejects.toThrow(
      "What was spent today could not be read or written, so the limit cannot be kept. Nothing was sent.",
    );
  });
});

describe("a day book in a folder", () => {
  it("is one book for every program that has the folder open, and private to its owner", async () => {
    const folder = join(await mkdtemp(join(tmpdir(), "nf-spent-")), "97");
    const books = [openDayBook(inFolder(folder)), openDayBook(inFolder(folder))];

    const taken = await Promise.all(
      Array.from({ length: 40 }, (_, index) => books[index % 2]?.take("2026-12-25", 10n, 150n)),
    );

    expect(taken.filter((correct) => correct !== undefined)).toHaveLength(15);
    expect(await books[1]?.spent("2026-12-25")).toBe(150n);
    expect(await books[0]?.spent("2026-12-26")).toBe(0n);
    expect(await readdir(folder)).toEqual(["2026-12-25"]);
    expect((await stat(join(folder, "2026-12-25"))).mode & 0o777).toBe(0o600);
  });

  it("gives back the room of a call that turned out to be free", async () => {
    const book = openDayBook(inFolder(join(await mkdtemp(join(tmpdir(), "nf-spent-")), "97")));
    const correct = await book.take("2026-12-25", 10n, 10n);
    expect(await book.take("2026-12-25", 1n, 10n)).toBeUndefined();

    await correct?.(0n);

    expect(await book.take("2026-12-25", 10n, 10n)).toBeDefined();
  });
});

describe("an amount someone typed", () => {
  it("is in cUSDC, and more than nothing", () => {
    expect(readAmount("0.01")).toBe(10_000n);
    expect(readAmount("5")).toBe(5_000_000n);
    for (const text of [undefined, "", "0", "0.000000", "-1", "1e3", "0.0000001", ".5", "1,000", "5 cUSDC"]) {
      expect(readAmount(text), text).toBeUndefined();
    }
  });
});
