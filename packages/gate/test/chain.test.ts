import { describe, expect, it, vi } from "vitest";
import type { Address, Hex, PublicClient } from "viem";
import { createChainSessionSource } from "../src/chain.ts";
import type { Decryptor } from "../src/chain.ts";
import { API_ID, PRICE, SESSION_ACCOUNT, VAULT } from "./helpers.ts";

const BUYER = "0x2222222222222222222222222222222222222222" as Address;
const SET_ASIDE_HANDLE = "0xaa00000000000000000000000000000000000000000000000000000000000001" as Hex;
const SPENT_HANDLE = "0xbb00000000000000000000000000000000000000000000000000000000000002" as Hex;
const NEW_SPENT_HANDLE = "0xcc00000000000000000000000000000000000000000000000000000000000003" as Hex;
const ZERO_HANDLE = `0x${"0".repeat(64)}` as Hex;

interface FakeLog {
  event: "SessionRevoked" | "SessionClosed" | "Settled";
  args: Record<string, unknown>;
  blockNumber: bigint;
}

interface FakeChain {
  head: bigint;
  /** The oldest block the provider still has events for. */
  oldest: bigint;
  /** How many sessions the vault has. Session 7 is this API's and the rest are another seller's. */
  count: bigint;
  logs: FakeLog[];
  session: {
    buyer: Address;
    apiId: bigint;
    sessionKey: Address;
    pricePerCall: bigint;
    expiresAt: bigint;
    revokedAt: bigint;
    closed: boolean;
    setAside: Hex;
    spent: Hex;
  };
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
    return id === 7n ? chain.session : { ...chain.session, apiId: API_ID + 1n };
  });
  const getBlock = vi.fn(async (params: { blockNumber: bigint }) => ({
    timestamp: chain.timestamps[params.blockNumber.toString(10)] ?? 0n,
  }));
  const getBlockNumber = vi.fn(async () => chain.head);

  const client = { getLogs, readContract, getBlock, getBlockNumber } as unknown as PublicClient;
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
      setAside: SET_ASIDE_HANDLE,
      spent: SPENT_HANDLE,
    },
    timestamps: {},
    ...overrides,
  };
}

async function sourceFor(chain: FakeChain, decryptor: Decryptor, logWindow?: bigint) {
  const fake = fakeClient(chain);
  const source = await createChainSessionSource({
    client: fake.client,
    vault: VAULT,
    apiId: API_ID,
    decryptor,
    ...(logWindow === undefined ? {} : { logWindow }),
  });
  return { source, ...fake };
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
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor({}), 20n);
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

  it("asks again next poll for a handle that did not decrypt", async () => {
    const chain = baseChain();
    const decryptor = fakeDecryptor({ [SET_ASIDE_HANDLE]: 10_000n });
    const { source } = await sourceFor(chain, decryptor);

    await source.snapshot();
    await source.snapshot();

    expect(decryptor.calls.length).toBe(2);
  });
});
