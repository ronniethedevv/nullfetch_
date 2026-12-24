import { QueriesObserver, QueryClient } from "@tanstack/react-query";
import { NotEntitledError, RelayerRequestFailedError } from "@zama-fhe/sdk";
import type { ZamaSDK } from "@zama-fhe/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { AT_ONCE, LIMIT_MS, amountOf, amountQueries, atMost, isLiveHandle } from "../src/lib/amounts.ts";
import type { Amount, AmountRead } from "../src/lib/amounts.ts";

const VAULT = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207";
const ACCOUNT = { address: "0x558dE301eAf2E06f8e3E96723b09d19560A93837", chainId: 97 } as const;
const ZERO = `0x${"00".repeat(32)}` as const;
const handle = (id: number): Hex => `0x${id.toString(16).padStart(64, "0")}`;

const notReady = () =>
  new RelayerRequestFailedError("Relayer API error [readiness_check_timed_out]: Ciphertext not ready", 503);
const notYours = () => new NotEntitledError({ encryptedValue: "", contractAddress: VAULT, account: ACCOUNT.address });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The page's numbers over a stand-in for Zama's network, where `ready` holds what it can answer for. */
function openPage(handles: Hex[], ready: Map<Hex, bigint>, failWith: () => Error = notReady) {
  const asked: { handles: Hex[]; timeout: number | undefined; signal: AbortSignal | undefined }[] = [];
  let out = 0;
  const page = { asked, mostOut: 0, permit: true, permitGone: 0, amounts: (): Amount[] => [] };

  const decryptValues = async (
    inputs: { encryptedValue: Hex }[],
    { signal, timeout }: { signal?: AbortSignal; timeout?: number } = {},
  ) => {
    asked.push({ handles: inputs.map((input) => input.encryptedValue), timeout, signal });
    out += 1;
    page.mostOut = Math.max(page.mostOut, out);
    try {
      // As the relayer does it: one answer for all of a request, and a wait when any part of it is not ready.
      const known = inputs.every(({ encryptedValue }) => ready.has(encryptedValue));
      await new Promise((resolve) => setTimeout(resolve, known ? 3_000 : (timeout ?? 3_600_000)));
      signal?.throwIfAborted();
      if (!inputs.every(({ encryptedValue }) => ready.has(encryptedValue))) throw failWith();
      return Object.fromEntries(inputs.map(({ encryptedValue }) => [encryptedValue, ready.get(encryptedValue)]));
    } finally {
      out -= 1;
    }
  };
  const sdk = {
    permits: { hasPermit: async () => page.permit },
    decryption: { decryptValues },
  } as unknown as ZamaSDK;

  const queriesFor = (shown: Hex[], unlocked: boolean) =>
    amountQueries({
      sdk,
      account: ACCOUNT,
      vault: VAULT,
      handles: shown,
      unlocked,
      onPermitGone: () => void (page.permitGone += 1),
    });
  const client = new QueryClient();
  const observer = new QueriesObserver(client, queriesFor(handles, true));
  let close = observer.subscribe(() => {});
  let shown = handles;
  page.amounts = () => observer.getCurrentResult().map((read, index) => amountOf(shown[index], read as AmountRead));
  const change = (next: Hex[], unlocked = true) => {
    shown = next;
    observer.setQueries(queriesFor(next, unlocked));
  };
  const reopen = () => {
    close();
    close = observer.subscribe(() => {});
  };
  return Object.assign(page, { change, reopen, close: () => close() });
}

describe("reading the numbers on a page", () => {
  it("shows every number that is ready while one is not", async () => {
    const [balance, setAside, spent] = [handle(1), handle(2), handle(3)];
    const page = openPage(
      [balance, setAside, spent],
      new Map([
        [setAside, 5_000n],
        [spent, 1_000n],
      ]),
    );

    await vi.advanceTimersByTimeAsync(3_100);
    expect(page.amounts()).toEqual(["reading", 5_000n, 1_000n]);
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    expect(page.amounts()).toEqual(["waiting", 5_000n, 1_000n]);
    expect(page.asked.every((request) => request.handles.length === 1 && request.timeout === LIMIT_MS)).toBe(true);
  });

  it("goes on asking for the one that is not, and shows it without a press", async () => {
    const ready = new Map<Hex, bigint>();
    const page = openPage([handle(1)], ready);

    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(page.amounts()).toEqual(["waiting"]);
    // Once a minute or so after the first few, and not in a tight loop.
    expect(page.asked.length).toBeGreaterThan(40);
    expect(page.asked.length).toBeLessThan(60);

    ready.set(handle(1), 7n);
    await vi.advanceTimersByTimeAsync(80_000);
    expect(page.amounts()).toEqual([7n]);
  });

  it("asks only for the number that changed, and keeps the others on the screen", async () => {
    const ready = new Map([
      [handle(1), 10n],
      [handle(2), 20n],
      [handle(3), 30n],
    ]);
    const page = openPage([handle(1), handle(2)], ready);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(page.asked).toHaveLength(2);

    page.change([handle(3), handle(2)]);
    expect(page.amounts()).toEqual(["reading", 20n]);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(page.amounts()).toEqual([30n, 20n]);
    expect(page.asked.map((request) => request.handles)).toEqual([[handle(1)], [handle(2)], [handle(3)]]);
  });

  it("does not ask again for a number it has when the page is opened again", async () => {
    const page = openPage([handle(1)], new Map([[handle(1), 10n]]));
    await vi.advanceTimersByTimeAsync(3_100);
    page.reopen();
    expect(page.amounts()).toEqual([10n]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.asked).toHaveLength(1);
  });

  it("asks for nothing before there is a permit", async () => {
    const page = openPage([], new Map([[handle(1), 1n]]));
    page.change([handle(1)], false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.asked).toEqual([]);
  });

  // The SDK asks the wallet for a signature when it finds none. A page left open for a day would have opened the
  // wallet by itself, once for each number it was still waiting for.
  it("stops when the permit has run out, and never leaves the wallet to be asked", async () => {
    const page = openPage([handle(1)], new Map());
    await vi.advanceTimersByTimeAsync(LIMIT_MS + 100);
    expect(page.asked).toHaveLength(1);

    page.permit = false;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(page.asked).toHaveLength(1);
    expect(page.permitGone).toBe(1);
  });

  it("believes that a number is not this account's to read only when it has been told so three times", async () => {
    const page = openPage([handle(1)], new Map(), notYours);
    await vi.advanceTimersByTimeAsync(LIMIT_MS + 100);
    expect(page.amounts()).toEqual(["reading"]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(page.amounts()).toEqual(["refused"]);
    expect(page.asked).toHaveLength(3);
  });

  it("does not take an endpoint that is a block behind for a refusal", async () => {
    const ready = new Map<Hex, bigint>();
    const page = openPage([handle(1)], ready, notYours);
    await vi.advanceTimersByTimeAsync(LIMIT_MS + 100);
    ready.set(handle(1), 9n);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.amounts()).toEqual([9n]);
  });

  it("does not send everything at once", async () => {
    const handles = Array.from({ length: AT_ONCE + 10 }, (_, index) => handle(index + 1));
    const page = openPage(handles, new Map(handles.map((one, index) => [one, BigInt(index)])));

    await vi.advanceTimersByTimeAsync(3_100);
    // The first ones asked for are the first ones shown.
    expect(page.amounts().filter((amount) => typeof amount === "bigint")).toHaveLength(AT_ONCE);
    expect(page.amounts().slice(AT_ONCE)).toEqual(Array(10).fill("reading"));
    await vi.advanceTimersByTimeAsync(3_100);
    expect(page.amounts()).toEqual(handles.map((_, index) => BigInt(index)));
    expect(page.mostOut).toBe(AT_ONCE);
  });

  it("drops what is out and what is queued once the page is closed", async () => {
    const page = openPage(
      Array.from({ length: AT_ONCE + 10 }, (_, index) => handle(index + 1)),
      new Map(),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    page.close();
    expect(page.asked.every(({ signal }) => signal?.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(page.asked).toHaveLength(AT_ONCE);
  });
});

describe("what a handle is worth", () => {
  const read = (over: Partial<AmountRead>): AmountRead => ({ status: "pending", failureReason: null, ...over });

  // The bug this covers: a wallet with no balance pressed Show, signed the permit, and the card
  // read "not readable by this account" about its own empty balance. An unwritten row is a known
  // zero, and it is never asked for precisely because the relayer cannot read it.
  it("reads a row the vault never wrote as zero, with a permit or without", () => {
    expect(amountOf(ZERO, undefined)).toBe(0n);
    expect(amountOf(ZERO, read({}))).toBe(0n);
  });

  it("is hidden until there is a permit, and until the handle itself has been read", () => {
    expect(amountOf(handle(1), undefined)).toBe("hidden");
    expect(amountOf(undefined, undefined)).toBe("hidden");
  });

  // Showing 0 for a balance that could not be read would be the opposite mistake.
  it("never turns a number it has no answer for into zero", () => {
    expect(amountOf(handle(1), read({ status: "success", data: {} }))).toBe("reading");
    expect(amountOf(handle(1), read({ status: "success", data: { [handle(1)]: "nope" } as never }))).toBe("reading");
    expect(amountOf(handle(1), read({ failureReason: notReady() }))).toBe("waiting");
  });

  it("keeps a real zero a zero", () => {
    expect(amountOf(handle(1), read({ status: "success", data: { [handle(1)]: 0n } }))).toBe(0n);
  });
});

describe("deciding whether a handle can be decrypted", () => {
  it("accepts a written handle", () => {
    expect(isLiveHandle(`0x${"ab".repeat(32)}`)).toBe(true);
  });

  it("rejects the all-zero handle a contract has never written", () => {
    // Asking the relayer for one of these fails rather than returning zero, and on a fresh session
    // every handle is one.
    expect(isLiveHandle(ZERO)).toBe(false);
  });

  it("rejects anything that is not a 32-byte hex string", () => {
    expect(isLiveHandle(undefined)).toBe(false);
    expect(isLiveHandle("0x1234" as `0x${string}`)).toBe(false);
  });
});

describe("running a few jobs at once", () => {
  it("keeps to the limit and the order, and a job that fails gives up its place", async () => {
    const inTurn = atMost(2);
    const started: number[] = [];
    const done = [0, 1, 2, 3].map((id) =>
      inTurn(async () => {
        started.push(id);
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (id === 0) throw new Error("no");
        return id;
      }).catch(() => "failed"),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual([0, 1, 2, 3]);
    await vi.advanceTimersByTimeAsync(100);
    expect(await Promise.all(done)).toEqual(["failed", 1, 2, 3]);
  });
});
