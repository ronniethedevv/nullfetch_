import { RelayerRequestFailedError } from "@zama-fhe/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address, Hex, PublicClient } from "viem";
import { createChainSessionSource } from "../src/chain.ts";
import type { ChainSessionSourceOptions, Decryptor } from "../src/chain.ts";
import { API_ID, PRICE, SESSION_ACCOUNT, VAULT } from "./helpers.ts";

const BUYER = "0x2222222222222222222222222222222222222222" as Address;
const SET_ASIDE_HANDLE = "0xaa00000000000000000000000000000000000000000000000000000000000001" as Hex;
const SPENT_HANDLE = "0xbb00000000000000000000000000000000000000000000000000000000000002" as Hex;
const DAILY_HANDLE = "0xdd00000000000000000000000000000000000000000000000000000000000009" as Hex;
const NEW_SPENT_HANDLE = "0xcc00000000000000000000000000000000000000000000000000000000000003" as Hex;
const ZERO_HANDLE = `0x${"0".repeat(64)}` as Hex;

interface FakeLog {
  event: "SessionRevoked" | "SessionClosed" | "Settled";
  args: Record<string, unknown>;
  blockNumber: bigint;
}

interface OnChain {
  buyer: Address;
  apiId: bigint;
  sessionKey: Address;
  pricePerCall: bigint;
  expiresAt: bigint;
  revokedAt: bigint;
  closed: boolean;
  day: number;
  setAside: Hex;
  spent: Hex;
  dailyLimit: Hex;
  dayCeiling: Hex;
}

interface FakeChain {
  head: bigint;
  /** The oldest block the provider still has events for. */
  oldest: bigint;
  /** How many sessions the vault has. Session 7 is this API's and the rest are another seller's. */
  count: bigint;
  logs: FakeLog[];
  session: OnChain;
  /** More sessions of this API, by id, where they differ from session 7. */
  more: Record<string, Partial<OnChain>>;
  timestamps: Record<string, bigint>;
}

function fakeClient(chain: FakeChain) {
  const getLogs = vi.fn(async (params: { event: { name: string }; fromBlock: bigint; toBlock: bigint }) => {
    if (params.fromBlock < chain.oldest) throw new Error("pruned history unavailable");
    return chain.logs
      .filter(
        (log) =>
          log.event === params.event.name && log.blockNumber >= params.fromBlock && log.blockNumber <= params.toBlock,
      )
      .map((log) => ({ args: log.args, blockNumber: log.blockNumber }));
  });
  const readContract = vi.fn(async (params: { functionName: string; args?: readonly [bigint] }) => {
    if (params.functionName === "sessionCount") return chain.count;
    const id = params.args?.[0] ?? 0n;
    if (id > chain.count) throw new Error("UnknownSession");
    // A copy, as it would be off the wire: what the chain says later does not change what it said.
    if (id === 7n) return { ...chain.session };
    return { ...chain.session, apiId: API_ID + 1n, ...chain.more[id.toString(10)] };
  });
  const getBlock = vi.fn(async (params?: { blockNumber: bigint }) => {
    const number = params?.blockNumber ?? chain.head;
    return { number, timestamp: chain.timestamps[number.toString(10)] ?? 0n };
  });

  const client = { getLogs, readContract, getBlock } as unknown as PublicClient;
  return { client, getLogs, readContract, getBlock };
}

function fakeDecryptor(values: Record<string, bigint>): Decryptor & { calls: Hex[][] } {
  const calls: Hex[][] = [];
  return {
    calls,
    async decrypt(handles) {
      calls.push([...handles]);
      const out = new Map<Hex, bigint>();
      for (const handle of handles) {
        const value = values[handle];
        if (value !== undefined) out.set(handle, value);
      }
      return out;
    },
  };
}

function baseChain(overrides: Partial<FakeChain> = {}): FakeChain {
  return {
    head: 100n,
    oldest: 0n,
    count: 7n,
    logs: [],
    session: {
      buyer: BUYER,
      apiId: API_ID,
      sessionKey: SESSION_ACCOUNT.address,
      pricePerCall: PRICE,
      expiresAt: 2_000_000_000n,
      revokedAt: 0n,
      closed: false,
      day: 0,
      setAside: SET_ASIDE_HANDLE,
      spent: SPENT_HANDLE,
      // No daily limit. On chain it has a handle of its own; one for both keeps these tests to their subject.
      dailyLimit: SET_ASIDE_HANDLE,
      dayCeiling: SET_ASIDE_HANDLE,
    },
    more: {},
    timestamps: {},
    ...overrides,
  };
}

async function sourceFor(
  chain: FakeChain,
  decryptor: Decryptor,
  options: Partial<Pick<ChainSessionSourceOptions, "logWindow" | "readAgainMs" | "onUnread">> = {},
) {
  const fake = fakeClient(chain);
  const source = await createChainSessionSource({
    client: fake.client,
    vault: VAULT,
    apiId: API_ID,
    decryptor,
    readAgainMs: 1,
    ...options,
  });
  return { source, ...fake };
}

/** The handles of another session of this API, and what is behind them. */
function sessionOf(id: number) {
  const setAside = `0xaa${id.toString(16).padStart(62, "0")}` as Hex;
  const spent = `0xbb${id.toString(16).padStart(62, "0")}` as Hex;
  const limits = { dailyLimit: setAside, dayCeiling: setAside };
  return {
    onChain: { apiId: API_ID, setAside, spent, ...limits },
    amounts: { [setAside]: BigInt(id) * 1_000n, [spent]: 0n },
  };
}

/** Looks again at once and not every fifty milliseconds, for what happens within a few of them. */
const soon = <T>(check: () => T): Promise<T> => vi.waitFor(check, { interval: 1 });

/** A relayer that says nothing to the next request once told to be slow, until `answer` is called. */
function slowRelayer(values: Record<string, bigint>) {
  const quick = fakeDecryptor(values);
  let answer = (): void => {};
  let slow = false;
  return {
    calls: quick.calls,
    beSlow: () => void (slow = true),
    answer: () => answer(),
    async decrypt(handles: readonly Hex[]) {
      const found = await quick.decrypt(handles);
      if (!slow) return found;
      slow = false;
      await new Promise<void>((resolve) => (answer = resolve));
      return found;
    },
  };
}

describe("reading sessions off the chain", () => {
  it("builds a record from an open event and the contract's own view", async () => {
    const chain = baseChain();
    const decryptor = fakeDecryptor({ [SET_ASIDE_HANDLE]: 10_000n, [SPENT_HANDLE]: 1_000n });
    const { source } = await sourceFor(chain, decryptor);

    const [session] = await source.snapshot();

    expect(session).toEqual({
      sessionId: 7n,
      buyer: BUYER,
      apiId: API_ID,
      sessionKey: SESSION_ACCOUNT.address,
      pricePerCall: PRICE,
      expiresAt: 2_000_000_000n,
      revokedAt: 0n,
      closed: false,
      setAside: 10_000n,
      spent: 1_000n,
      dailyLimit: 10_000n,
      dayCeiling: 10_000n,
      day: 0,
    });
  });

  it("leaves out sessions that belong to another seller", async () => {
    const { source, readContract } = await sourceFor(baseChain({ count: 60n }), fakeDecryptor({}));
    const sessions = await source.snapshot();

    expect(sessions.map((entry) => entry.sessionId)).toEqual([7n]);
    // All sixty were looked at, over more than one round.
    const asked = readContract.mock.calls.map((call) => call[0].args?.[0]).filter((id) => id !== undefined);
    expect(new Set(asked).size).toBe(60);
  });

  // What stopped the first hosted seller from starting: its provider had dropped the vault's early blocks.
  it("starts on a provider that no longer has the vault's early events", async () => {
    const chain = baseChain({ head: 1_000_000n, oldest: 999_000n });
    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 5n, [SPENT_HANDLE]: 0n }));

    expect((await source.snapshot())[0]?.setAside).toBe(5n);
  });

  it("picks up a session opened while it runs, and reads each only once", async () => {
    const chain = baseChain({ count: 6n });
    const { source, readContract } = await sourceFor(
      chain,
      fakeDecryptor({ [SET_ASIDE_HANDLE]: 5n, [SPENT_HANDLE]: 0n }),
    );
    expect(await source.snapshot()).toEqual([]);

    chain.count = 7n;
    expect((await source.snapshot()).map((entry) => entry.sessionId)).toEqual([7n]);
    readContract.mockClear();
    await source.snapshot();

    expect(readContract.mock.calls.map((call) => call[0].functionName)).toEqual(["sessionCount"]);
  });

  it("goes on from where it was when a read fails part of the way", async () => {
    const chain = baseChain({ count: 30n });
    const { source, readContract } = await sourceFor(chain, fakeDecryptor({}));
    const answer = readContract.getMockImplementation();
    readContract.mockImplementation(async (params) => {
      if (params.args?.[0] === 30n) throw new Error("rate limited");
      return answer?.(params) as never;
    });
    await expect(source.snapshot()).rejects.toThrow("rate limited");

    if (answer !== undefined) readContract.mockImplementation(answer);
    readContract.mockClear();
    expect((await source.snapshot()).map((entry) => entry.sessionId)).toEqual([7n]);
    const asked = readContract.mock.calls.map((call) => call[0].args?.[0]).filter((id) => id !== undefined);
    expect(asked).not.toContain(1n);
    expect(asked).toContain(30n);
  });

  it("reads the log range in windows, because public endpoints cap it", async () => {
    const chain = baseChain({ head: 70n });
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor({}), { logWindow: 20n });
    await source.snapshot();

    // Fifty blocks before the head, so 20 to 70 in windows of 20.
    const windows = getLogs.mock.calls.filter((call) => call[0].event.name === "Settled");
    expect(windows.length).toBe(3);
    expect(windows[0]?.[0]).toMatchObject({ fromBlock: 20n, toBlock: 39n });
    expect(windows[2]?.[0]).toMatchObject({ fromBlock: 60n, toBlock: 70n });
  });

  it("does not re-read blocks it has already seen", async () => {
    const chain = baseChain();
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 1n, [SPENT_HANDLE]: 0n }));

    await source.snapshot();
    const afterFirst = getLogs.mock.calls.length;
    chain.head = 100n;
    await source.snapshot();

    expect(getLogs.mock.calls.length).toBe(afterFirst);
  });
});

describe("state that changes", () => {
  it("takes revokedAt from the block the revoke landed in, as the contract did", async () => {
    const chain = baseChain();
    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 1n, [SPENT_HANDLE]: 0n }));
    expect((await source.snapshot())[0]?.revokedAt).toBe(0n);

    chain.logs.push({ event: "SessionRevoked", blockNumber: 105n, args: { sessionId: 7n } });
    chain.timestamps["105"] = 1_700_000_500n;
    chain.head = 110n;
    const [session] = await source.snapshot();

    expect(session?.revokedAt).toBe(1_700_000_500n);
  });

  // A public endpoint is many nodes, and the one that describes a session can be behind the one that told of
  // its revoke. The two come together often: a revoke is what makes a gate settle early.
  it("does not forget a revoke when a node that is behind describes the session", async () => {
    const chain = baseChain();
    const decryptor = fakeDecryptor({ [SET_ASIDE_HANDLE]: 10_000n, [SPENT_HANDLE]: 0n, [NEW_SPENT_HANDLE]: 3_000n });
    const { source, readContract } = await sourceFor(chain, decryptor);
    const [session] = await source.snapshot();

    // The node is asked about the session after a settlement, and answers once the rest has happened.
    let describeIt = (): void => {};
    const answer = readContract.getMockImplementation();
    readContract.mockImplementation(async (params) => {
      if (params.functionName !== "getSession") return answer?.(params) as never;
      await new Promise<void>((resolve) => (describeIt = resolve));
      return { ...chain.session, revokedAt: 0n, closed: false, spent: NEW_SPENT_HANDLE } as never;
    });
    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.head = 101n;
    await source.snapshot();

    chain.logs.push({ event: "SessionRevoked", blockNumber: 105n, args: { sessionId: 7n } });
    chain.logs.push({ event: "SessionClosed", blockNumber: 106n, args: { sessionId: 7n } });
    chain.timestamps["105"] = 1_700_000_500n;
    chain.head = 110n;
    await source.snapshot();
    describeIt();
    await soon(() => expect(session?.spent).toBe(3_000n));

    expect(session).toMatchObject({ revokedAt: 1_700_000_500n, closed: true });
  });

  it("marks a session closed", async () => {
    const chain = baseChain();
    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 1n, [SPENT_HANDLE]: 0n }));
    expect((await source.snapshot())[0]?.closed).toBe(false);

    chain.logs.push({ event: "SessionClosed", blockNumber: 105n, args: { sessionId: 7n } });
    chain.head = 110n;
    const [session] = await source.snapshot();

    expect(session?.closed).toBe(true);
  });

  it("ignores events for sessions of another API, which arrive unfiltered", async () => {
    const chain = baseChain();
    chain.logs.push({ event: "SessionClosed", blockNumber: 60n, args: { sessionId: 99n } });

    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 1n, [SPENT_HANDLE]: 0n }));
    const sessions = await source.snapshot();

    expect(sessions.map((entry) => entry.sessionId)).toEqual([7n]);
  });
});

// The gate stops taking calls when this falls too far behind, so it must not be told it has seen a block when
// a revoke in that block would have been missed.
describe("how far it has read", () => {
  const AMOUNTS = { [SET_ASIDE_HANDLE]: 10_000n, [SPENT_HANDLE]: 1_000n, [NEW_SPENT_HANDLE]: 3_000n };

  it("goes by when the last block was made, not by when it was asked for", async () => {
    const chain = baseChain({ timestamps: { "100": 5_000n, "110": 5_010n } });
    const { source } = await sourceFor(chain, fakeDecryptor(AMOUNTS));
    expect(source.lastBlockTime()).toBe(0);

    await source.snapshot();
    expect(source.lastBlockTime()).toBe(5_000);
    // An endpoint stuck on one block answers every time, and says nothing new.
    await source.snapshot();
    expect(source.lastBlockTime()).toBe(5_000);

    chain.head = 110n;
    await source.snapshot();
    expect(source.lastBlockTime()).toBe(5_010);
  });

  it("does not count a block whose events could not be read", async () => {
    const chain = baseChain({ timestamps: { "100": 5_000n, "110": 5_010n } });
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor(AMOUNTS));
    await source.snapshot();

    chain.head = 110n;
    getLogs.mockRejectedValueOnce(new Error("rate limited"));
    await expect(source.snapshot()).rejects.toThrow("rate limited");
    expect(source.lastBlockTime()).toBe(5_000);
  });

  it("is not taken back by a node that is behind, or by a read that ends out of turn", async () => {
    const chain = baseChain({ timestamps: { "90": 4_990n, "100": 5_000n, "110": 5_010n } });
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor(AMOUNTS));
    await source.snapshot();
    chain.head = 90n;
    await source.snapshot();
    expect(source.lastBlockTime()).toBe(5_000);

    // One read is held up over the logs while a second one, from a later block, begins and ends.
    chain.head = 105n;
    chain.timestamps["105"] = 5_005n;
    let release = (): void => {};
    const answer = getLogs.getMockImplementation();
    getLogs.mockImplementationOnce(async (params) => {
      await new Promise<void>((resolve) => (release = resolve));
      return answer?.(params) ?? [];
    });
    const early = source.snapshot();
    await vi.waitFor(() => expect(getLogs.mock.lastCall?.[0].toBlock).toBe(105n));
    chain.head = 110n;
    await source.snapshot();
    release();
    await early;
    expect(source.lastBlockTime()).toBe(5_010);
  });

  // Zama's relayer is another service, and an app is no less revoked while it is down.
  it("goes on when the relayer is down, and still learns of a revoke", async () => {
    const chain = baseChain({ timestamps: { "100": 5_000n, "105": 5_005n, "110": 5_010n } });
    const decryptor = fakeDecryptor(AMOUNTS);
    const { source } = await sourceFor(chain, decryptor);
    const [session] = await source.snapshot();

    decryptor.decrypt = async () => {
      throw new Error("relayer unavailable");
    };
    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.head = 101n;
    await source.snapshot();
    chain.logs.push({ event: "SessionRevoked", blockNumber: 105n, args: { sessionId: 7n } });
    chain.head = 110n;
    await source.snapshot();

    expect(source.lastBlockTime()).toBe(5_010);
    expect(session).toMatchObject({ revokedAt: 5_005n, spent: 1_000n });
  });

  it("reads on while the relayer keeps it waiting, and after a while goes on without it", async () => {
    const chain = baseChain({ timestamps: { "100": 5_000n, "105": 5_005n, "110": 5_010n } });
    const relayer = slowRelayer(AMOUNTS);
    const { source } = await sourceFor(chain, relayer, { readAgainMs: 20 });
    await source.snapshot();

    relayer.beSlow();
    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.session.spent = NEW_SPENT_HANDLE;
    chain.head = 101n;
    const waiting = source.snapshot();
    await soon(() => expect(relayer.calls.length).toBe(2));
    chain.logs.push({ event: "SessionRevoked", blockNumber: 105n, args: { sessionId: 7n } });
    chain.head = 110n;

    const [session] = await waiting;
    expect(session).toMatchObject({ revokedAt: 5_005n, spent: 1_000n });
    expect(source.lastBlockTime()).toBe(5_010);

    // The answer still lands where it belongs when it comes.
    relayer.answer();
    await soon(() => expect(session?.spent).toBe(3_000n));
  });

  it("carries on if a read fails while the relayer keeps it waiting", async () => {
    const chain = baseChain({ timestamps: { "100": 5_000n, "110": 5_010n } });
    const relayer = slowRelayer(AMOUNTS);
    const { source, getBlock } = await sourceFor(chain, relayer, { readAgainMs: 20 });
    relayer.beSlow();
    const waiting = source.snapshot();
    await soon(() => expect(relayer.calls.length).toBe(1));

    getBlock.mockRejectedValueOnce(new Error("rate limited"));
    chain.head = 110n;
    await waiting;

    expect(source.lastBlockTime()).toBe(5_010);
  });
});

// A request for several values fails as a whole when one is not ready. On a slow day for Zama's network that kept
// a gate from starting at all, because one session on its listing had been opened a few minutes before.
describe("sessions that are not ready", () => {
  afterEach(() => void vi.useRealTimers());

  const eight = sessionOf(8);
  const AMOUNTS = { [SET_ASIDE_HANDLE]: 10_000n, [SPENT_HANDLE]: 1_000n, ...eight.amounts };

  it("holds up no other session, and asks again until it can be read", async () => {
    const chain = baseChain({ count: 8n, more: { "8": eight.onChain } });
    const decryptor = fakeDecryptor(AMOUNTS);
    let ready = false;
    const { decrypt } = decryptor;
    decryptor.decrypt = async (handles) => {
      if (!ready && handles.includes(SET_ASIDE_HANDLE)) throw new Error("Request timed out");
      return decrypt(handles);
    };
    const { source } = await sourceFor(chain, decryptor);

    const [first, second] = await source.snapshot();
    expect(first).toMatchObject({ sessionId: 7n, pricePerCall: PRICE });
    expect([first?.setAside, first?.spent]).toEqual([undefined, undefined]);
    expect(second).toMatchObject({ sessionId: 8n, setAside: 8_000n, spent: 0n });

    ready = true;
    await vi.waitFor(async () => {
      await source.snapshot();
      expect(first).toMatchObject({ setAside: 10_000n, spent: 1_000n });
    });
  });

  it("asks about a session that opens while the relayer is busy with another", async () => {
    const chain = baseChain({ more: { "8": eight.onChain } });
    const relayer = slowRelayer(AMOUNTS);
    const { source } = await sourceFor(chain, relayer, { readAgainMs: 20 });
    relayer.beSlow();
    const waiting = source.snapshot();
    await soon(() => expect(relayer.calls.length).toBe(1));
    chain.count = 8n;

    expect((await waiting).map((entry) => [entry.sessionId, entry.setAside])).toEqual([
      [7n, undefined],
      [8n, 8_000n],
    ]);
  });

  it("asks about five at a time, and about each on its own", async () => {
    const others = Array.from({ length: 12 }, (_, index) => ({ id: 8 + index, ...sessionOf(8 + index) }));
    const chain = baseChain({
      count: 19n,
      more: Object.fromEntries(others.map(({ id, onChain }) => [id, onChain])),
    });
    chain.session.apiId = API_ID + 1n;
    const quick = fakeDecryptor(Object.assign({}, ...others.map(({ amounts }) => amounts)) as Record<string, bigint>);
    let out = 0;
    let most = 0;
    const { source } = await sourceFor(chain, {
      async decrypt(handles) {
        out += 1;
        most = Math.max(most, out);
        await new Promise((resolve) => setTimeout(resolve, 2));
        out -= 1;
        return quick.decrypt(handles);
      },
    });

    const sessions = await source.snapshot();
    await vi.waitFor(() => expect(sessions.map((entry) => entry.setAside)).not.toContain(undefined));

    expect(sessions.map((entry) => entry.setAside)).toEqual(others.map(({ id }) => BigInt(id) * 1_000n));
    expect(most).toBe(5);
    expect(quick.calls).toHaveLength(12);
    expect(quick.calls.every((handles) => handles.length === 2)).toBe(true);
  });

  // Ten sessions settled together are ten new amounts to read, and none of them is holding anyone up.
  it("asks about a new session before it brings the others up to date", async () => {
    const settled = Array.from({ length: 9 }, (_, index) => ({ id: 8 + index, ...sessionOf(8 + index) }));
    const chain = baseChain({
      count: 16n,
      more: Object.fromEntries([...settled, { id: 17, ...sessionOf(17) }].map(({ id, onChain }) => [id, onChain])),
    });
    const quick = fakeDecryptor({
      ...AMOUNTS,
      ...(Object.assign({}, ...settled.map(({ amounts }) => amounts)) as Record<string, bigint>),
      ...sessionOf(17).amounts,
    });
    const { source } = await sourceFor(chain, quick);
    await source.snapshot();
    quick.calls.length = 0;

    const sessionIds = [7n, ...settled.map(({ id }) => BigInt(id))];
    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds } });
    chain.count = 17n;
    chain.head = 101n;
    await source.snapshot();

    expect(quick.calls).toHaveLength(11);
    expect(quick.calls[0]).toContain(sessionOf(17).onChain.setAside);
  });

  it("asks about a new session before it tries those that failed again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    const stuck = Array.from({ length: 6 }, (_, index) => ({ id: 8 + index, ...sessionOf(8 + index) }));
    const chain = baseChain({
      count: 13n,
      more: Object.fromEntries([...stuck, { id: 14, ...sessionOf(14) }].map(({ id, onChain }) => [id, onChain])),
    });
    chain.session.apiId = API_ID + 1n;
    const asked: Hex[] = [];
    const { source } = await sourceFor(chain, {
      async decrypt(handles) {
        asked.push(...handles);
        throw new Error("Request timed out");
      },
    });
    await source.snapshot();
    expect(asked).toHaveLength(12);

    vi.setSystemTime(60_000);
    chain.count = 14n;
    asked.length = 0;
    await source.snapshot();

    expect(asked).toHaveLength(14);
    expect(asked[0]).toBe(sessionOf(14).onChain.setAside);
  });

  it("leaves one that fails alone for longer each time, or for as long as the relayer says", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    const failure = { error: new Error("Request timed out") };
    let asked = 0;
    const { source } = await sourceFor(
      baseChain(),
      {
        async decrypt() {
          asked += 1;
          throw failure.error;
        },
      },
      { readAgainMs: 1_000 },
    );
    const askedAt = async (ms: number): Promise<number> => {
      vi.setSystemTime(ms);
      await source.snapshot();
      return asked;
    };

    expect(await askedAt(0)).toBe(1);
    expect(await askedAt(1_999)).toBe(1);
    expect(await askedAt(2_000)).toBe(2);
    expect(await askedAt(5_999)).toBe(2);
    failure.error = new RelayerRequestFailedError("Too many requests", 429, { retryAfter: 90 });
    expect(await askedAt(6_000)).toBe(3);
    expect(await askedAt(95_999)).toBe(3);
    failure.error = new Error("Request timed out");
    for (let more = 1; more <= 10; more += 1) expect(await askedAt(96_000 + (more - 1) * 60_000)).toBe(3 + more);
    // Never longer than a minute, however often it has failed.
    expect(await askedAt(96_000 + 9 * 60_000 + 59_999)).toBe(13);
  });

  it.each([0, -1, Number.NaN])("does not start with a pause of %s, or it would ask for ever", async (readAgainMs) => {
    await expect(sourceFor(baseChain(), fakeDecryptor({}), { readAgainMs })).rejects.toThrow(/must be positive/);
  });

  it("says so once, and again only if it fails after it has been read", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    const chain = baseChain();
    const decryptor = fakeDecryptor(AMOUNTS);
    const { decrypt } = decryptor;
    const onUnread = vi.fn();
    const { source } = await sourceFor(chain, decryptor, { onUnread });
    const down = new Error("relayer unavailable");
    const readAt = async (ms: number): Promise<void> => {
      vi.setSystemTime(ms);
      await source.snapshot();
    };

    decryptor.decrypt = async () => {
      throw down;
    };
    for (const ms of [0, 60_000, 120_000]) await readAt(ms);
    expect(onUnread.mock.calls).toEqual([[7n, down]]);

    decryptor.decrypt = decrypt;
    await readAt(180_000);
    decryptor.decrypt = async () => {
      throw down;
    };
    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.head = 101n;
    await readAt(240_000);
    expect(onUnread).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["closed", { closed: true }],
    ["revoked", { revokedAt: 4_000n }],
    ["expired by the chain's own clock", { expiresAt: 5_000n }],
  ])("asks nothing about one that is %s, and still knows it", async (_, change) => {
    const chain = baseChain({ timestamps: { "100": 5_000n } });
    Object.assign(chain.session, change);
    const decryptor = fakeDecryptor(AMOUNTS);
    const { source } = await sourceFor(chain, decryptor);

    expect(await source.snapshot()).toMatchObject([{ sessionId: 7n, ...change }]);
    expect(decryptor.calls).toEqual([]);
  });
});

describe("decryption", () => {
  it("reads setAside once and spent again only after a settlement", async () => {
    const chain = baseChain();
    const decryptor = fakeDecryptor({
      [SET_ASIDE_HANDLE]: 10_000n,
      [SPENT_HANDLE]: 1_000n,
      [NEW_SPENT_HANDLE]: 3_000n,
    });
    const { source } = await sourceFor(chain, decryptor);

    await source.snapshot();
    expect(decryptor.calls.length).toBe(1);

    // Nothing happened: no handle changed, so there is nothing to ask the relayer.
    chain.head = 110n;
    await source.snapshot();
    expect(decryptor.calls.length).toBe(1);

    // A settlement moved `spent`, which means a new handle and a stale plaintext. The log lands in
    // a block above the head the source has already read, as one would on a live chain.
    chain.logs.push({ event: "Settled", blockNumber: 115n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.session.spent = NEW_SPENT_HANDLE;
    chain.head = 120n;
    const [session] = await source.snapshot();

    expect(decryptor.calls.length).toBe(2);
    expect(decryptor.calls[1]).toEqual([NEW_SPENT_HANDLE]);
    expect(session?.spent).toBe(3_000n);
  });

  it("asks again about a settlement that lands while the one before it is being decrypted", async () => {
    const LAST_SPENT_HANDLE = "0xdd00000000000000000000000000000000000000000000000000000000000004" as Hex;
    const chain = baseChain();
    const relayer = slowRelayer({
      [SET_ASIDE_HANDLE]: 10_000n,
      [SPENT_HANDLE]: 1_000n,
      [NEW_SPENT_HANDLE]: 3_000n,
      [LAST_SPENT_HANDLE]: 4_000n,
    });
    const { source } = await sourceFor(chain, relayer);
    const [session] = await source.snapshot();

    relayer.beSlow();
    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.session.spent = NEW_SPENT_HANDLE;
    chain.head = 101n;
    await source.snapshot();
    chain.logs.push({ event: "Settled", blockNumber: 102n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.session.spent = LAST_SPENT_HANDLE;
    chain.head = 102n;
    await source.snapshot();
    // One question at a time about a session, or the two answers could land out of turn.
    expect(relayer.calls.length).toBe(2);

    relayer.answer();
    await soon(() => expect(session?.spent).toBe(4_000n));
    expect(relayer.calls.slice(2)).toEqual([[LAST_SPENT_HANDLE]]);
  });

  it("does not take spending back when a node that is behind describes the session", async () => {
    const chain = baseChain();
    const decryptor = fakeDecryptor({
      [SET_ASIDE_HANDLE]: 10_000n,
      [SPENT_HANDLE]: 1_000n,
      [NEW_SPENT_HANDLE]: 3_000n,
    });
    chain.session.spent = NEW_SPENT_HANDLE;
    const { source } = await sourceFor(chain, decryptor);
    await source.snapshot();

    chain.logs.push({ event: "Settled", blockNumber: 101n, args: { apiId: API_ID, sessionIds: [7n] } });
    chain.session.spent = SPENT_HANDLE;
    chain.head = 101n;
    const [session] = await source.snapshot();

    expect(decryptor.calls.at(-1)).toEqual([SPENT_HANDLE]);
    expect(session?.spent).toBe(3_000n);
  });

  it("treats an uninitialized handle as zero without asking the relayer", async () => {
    const chain = baseChain();
    chain.session.spent = ZERO_HANDLE;
    const decryptor = fakeDecryptor({ [SET_ASIDE_HANDLE]: 10_000n });
    const { source } = await sourceFor(chain, decryptor);

    const [session] = await source.snapshot();

    expect(session?.spent).toBe(0n);
    expect(decryptor.calls[0]).toEqual([SET_ASIDE_HANDLE]);
  });

  // A handle the settler cannot read must not become a zero. Zero would read as "nothing spent"
  // and let the gate serve calls the chain will never charge for.
  it("leaves a value undefined when the handle will not decrypt", async () => {
    const chain = baseChain();
    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 10_000n }));

    const [session] = await source.snapshot();

    expect(session?.setAside).toBe(10_000n);
    expect(session?.spent).toBeUndefined();
  });

  it("asks again later for a handle that did not decrypt, and not for what it has", async () => {
    const chain = baseChain();
    Object.assign(chain.session, { dailyLimit: DAILY_HANDLE, dayCeiling: DAILY_HANDLE });
    const amounts: Record<string, bigint> = { [SET_ASIDE_HANDLE]: 10_000n, [DAILY_HANDLE]: 4_000n };
    const decryptor = fakeDecryptor(amounts);
    const onUnread = vi.fn();
    const { source } = await sourceFor(chain, decryptor, { onUnread });

    const [session] = await source.snapshot();
    expect(onUnread).toHaveBeenCalledExactlyOnceWith(7n, expect.any(Error));

    amounts[SPENT_HANDLE] = 1_000n;
    await vi.waitFor(async () => {
      await source.snapshot();
      expect(session?.spent).toBe(1_000n);
    });
    // The day's ceiling goes with `spent`: the two are taken over together.
    expect(decryptor.calls).toEqual([
      [SET_ASIDE_HANDLE, DAILY_HANDLE, SPENT_HANDLE],
      [SPENT_HANDLE, DAILY_HANDLE],
    ]);
  });
});

describe("the daily limit", () => {
  const CEILING = "0xee00000000000000000000000000000000000000000000000000000000000005" as Hex;
  const AMOUNTS = {
    [SET_ASIDE_HANDLE]: 10_000n,
    [DAILY_HANDLE]: 4_000n,
    [SPENT_HANDLE]: 1_000n,
    [NEW_SPENT_HANDLE]: 3_000n,
    [CEILING]: 5_000n,
  };
  const limitedChain = () => {
    const chain = baseChain();
    Object.assign(chain.session, { day: 40, dailyLimit: DAILY_HANDLE, dayCeiling: DAILY_HANDLE });
    return chain;
  };
  const settledAt = (chain: FakeChain, blockNumber: bigint, session: Partial<OnChain>): void => {
    chain.logs.push({ event: "Settled", blockNumber, args: { apiId: API_ID, sessionIds: [7n] } });
    Object.assign(chain.session, session);
    chain.head = blockNumber;
  };

  it("is read with the rest, in one question for the two that start out the same", async () => {
    const decryptor = fakeDecryptor(AMOUNTS);
    const { source } = await sourceFor(limitedChain(), decryptor);
    const [session] = await source.snapshot();

    expect(session).toMatchObject({ setAside: 10_000n, dailyLimit: 4_000n, dayCeiling: 4_000n, day: 40 });
    expect(decryptor.calls).toEqual([[SET_ASIDE_HANDLE, DAILY_HANDLE, SPENT_HANDLE]]);
  });

  it("reads the day's ceiling again after the first settlement of a day, and only then", async () => {
    const chain = limitedChain();
    const decryptor = fakeDecryptor(AMOUNTS);
    const { source } = await sourceFor(chain, decryptor);
    const [session] = await source.snapshot();

    settledAt(chain, 105n, { spent: NEW_SPENT_HANDLE });
    await source.snapshot();
    expect(decryptor.calls.at(-1)).toEqual([NEW_SPENT_HANDLE]);

    settledAt(chain, 110n, { day: 41, dayCeiling: CEILING });
    await source.snapshot();
    expect(decryptor.calls.at(-1)).toEqual([NEW_SPENT_HANDLE, CEILING]);
    expect(session).toMatchObject({ spent: 3_000n, dayCeiling: 5_000n, day: 41 });
  });

  // What was spent today beside yesterday's day would read as a day with nothing spent on it yet.
  it("does not take over what was spent on a new day until it has that day's ceiling", async () => {
    const chain = limitedChain();
    const amounts: Record<string, bigint> = { ...AMOUNTS };
    delete amounts[CEILING];
    const { source } = await sourceFor(chain, fakeDecryptor(amounts));
    const [session] = await source.snapshot();

    settledAt(chain, 105n, { spent: NEW_SPENT_HANDLE, day: 41, dayCeiling: CEILING });
    await source.snapshot();
    expect(session).toMatchObject({ spent: 1_000n, dayCeiling: 4_000n, day: 40 });

    amounts[CEILING] = 5_000n;
    await vi.waitFor(async () => {
      await source.snapshot();
      expect(session).toMatchObject({ spent: 3_000n, dayCeiling: 5_000n, day: 41 });
    });
  });

  it("does not go back a day when a node that is behind describes the session", async () => {
    const chain = limitedChain();
    const { source } = await sourceFor(chain, fakeDecryptor(AMOUNTS));
    const [session] = await source.snapshot();
    settledAt(chain, 105n, { spent: NEW_SPENT_HANDLE, day: 41, dayCeiling: CEILING });
    await source.snapshot();

    // Settled again for nothing new, and described by a node still on the day before.
    settledAt(chain, 106n, { day: 40, dayCeiling: DAILY_HANDLE });
    await source.snapshot();
    expect(session).toMatchObject({ dayCeiling: 5_000n, day: 41 });
  });
});
