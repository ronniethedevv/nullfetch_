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
  event: "SessionOpened" | "SessionRevoked" | "SessionClosed" | "Settled";
  args: Record<string, unknown>;
  blockNumber: bigint;
}

interface FakeChain {
  head: bigint;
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
    return chain.logs
      .filter(
        (log) =>
          log.event === params.event.name && log.blockNumber >= params.fromBlock && log.blockNumber <= params.toBlock,
      )
      .map((log) => ({ args: log.args, blockNumber: log.blockNumber }));
  });
  const readContract = vi.fn(async () => chain.session);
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
    logs: [
      {
        event: "SessionOpened",
        blockNumber: 50n,
        args: {
          sessionId: 7n,
          buyer: BUYER,
          apiId: API_ID,
          sessionKey: SESSION_ACCOUNT.address,
          pricePerCall: PRICE,
          expiresAt: 2_000_000_000n,
        },
      },
    ],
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
    deploymentBlock: 10n,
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

  it("asks only for this API's open events", async () => {
    const chain = baseChain();
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor({}));
    await source.snapshot();

    const openedCall = getLogs.mock.calls.find(
      (call) => (call[0] as { event: { name: string } }).event.name === "SessionOpened",
    );
    expect((openedCall?.[0] as { args?: { apiId?: bigint } }).args?.apiId).toBe(API_ID);
  });

  it("reads the log range in windows, because public endpoints cap it", async () => {
    const chain = baseChain({ head: 70n });
    const { source, getLogs } = await sourceFor(chain, fakeDecryptor({}), 20n);
    await source.snapshot();

    // Blocks 10 to 70 in windows of 20: four windows, four events each.
    const windows = getLogs.mock.calls.filter(
      (call) => (call[0] as { event: { name: string } }).event.name === "SessionOpened",
    );
    expect(windows.length).toBe(4);
    expect(windows[0]?.[0]).toMatchObject({ fromBlock: 10n, toBlock: 29n });
    expect(windows[3]?.[0]).toMatchObject({ fromBlock: 70n, toBlock: 70n });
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
    chain.logs.push({ event: "SessionRevoked", blockNumber: 60n, args: { sessionId: 7n } });
    chain.timestamps["60"] = 1_700_000_500n;
    chain.session.revokedAt = 1_700_000_500n;

    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 1n, [SPENT_HANDLE]: 0n }));
    const [session] = await source.snapshot();

    expect(session?.revokedAt).toBe(1_700_000_500n);
  });

  it("marks a session closed", async () => {
    const chain = baseChain();
    chain.logs.push({ event: "SessionClosed", blockNumber: 60n, args: { sessionId: 7n } });
    chain.session.closed = true;

    const { source } = await sourceFor(chain, fakeDecryptor({ [SET_ASIDE_HANDLE]: 1n, [SPENT_HANDLE]: 0n }));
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
