import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RelayerRequestFailedError } from "@zama-fhe/sdk";
import { describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { assertBatch } from "../src/chain-settler.ts";
import { createGate } from "../src/gate.ts";
import type { Gate } from "../src/gate.ts";
import {
  BACKOFF_START_MS,
  DEADLINE_MARGIN_SECONDS,
  createSettlementLoop,
  selectBatch,
  shouldSettleNow,
} from "../src/settlement.ts";
import type { BatchSender, SettlementBatch } from "../src/settlement.ts";
import { retryAfterMs } from "../src/wait.ts";
import { API_ID, CHAIN_ID, ORIGIN, PRICE, VAULT, fakeSource, jsonResponse, makeSession } from "./helpers.ts";
import type { SessionRecord } from "../src/sessions.ts";

const NOW = 1_700_000_000;
const GRACE = 7_200n;
const HASH = "0xfeed" as Hex;

async function gateWith(sessions: SessionRecord[], usage: Record<string, [bigint, bigint]> = {}): Promise<Gate> {
  const statePath = join(await mkdtemp(join(tmpdir(), "nf-settle-")), "state.json");
  const gate = await createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: ORIGIN,
    upstreamUrl: "https://upstream.example.com/rpc",
    sessions: fakeSource(sessions),
    statePath,
    now: () => NOW,
    fetch: (async () => jsonResponse({ ok: true })) as unknown as typeof globalThis.fetch,
  });
  for (const [sessionId, [reported, unsettled]] of Object.entries(usage)) {
    gate.ledger.setUsage(BigInt(sessionId), { reported, unsettled });
  }
  return gate;
}

function fakeSender(overrides: Partial<BatchSender> = {}): BatchSender & { sent: SettlementBatch[] } {
  const sent: SettlementBatch[] = [];
  return {
    sent,
    async maxBatch() {
      return 12;
    },
    async send(batch) {
      sent.push(batch);
      return HASH;
    },
    ...overrides,
  };
}

describe("choosing a batch", () => {
  it("skips sessions with nothing unsettled", async () => {
    const gate = await gateWith([makeSession()], { "7": [0n, 0n] });

    expect(selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 12 })).toBeNull();
  });

  it("sends cumulative totals, not deltas", async () => {
    const gate = await gateWith([makeSession()], { "7": [4_000n, 2_000n] });

    const batch = selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 12 });

    expect(batch).toEqual({ apiId: API_ID, sessionIds: [7n], cumulative: [6_000n] });
  });

  // The contract requires strictly increasing ids: it uses them both to dedupe and to bound its
  // loop, and a duplicate with a cached remaining would push `spent` past the set-aside.
  it("returns ids strictly increasing, whatever the urgency order was", async () => {
    const sessions = [9n, 3n, 7n].map((sessionId) => makeSession({ sessionId, expiresAt: BigInt(NOW) + 100_000n }));
    const gate = await gateWith(sessions, { "9": [0n, 3_000n], "3": [0n, 1_000n], "7": [0n, 2_000n] });

    const batch = selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 12 });

    expect(batch?.sessionIds).toEqual([3n, 7n, 9n]);
    expect(batch?.cumulative).toEqual([1_000n, 2_000n, 3_000n]);
  });

  it("caps the batch at what the contract accepts", async () => {
    const sessions = Array.from({ length: 20 }, (_unused, index) =>
      makeSession({ sessionId: BigInt(index + 1), expiresAt: BigInt(NOW) + 100_000n }),
    );
    const usage: Record<string, [bigint, bigint]> = {};
    for (const session of sessions) usage[session.sessionId.toString(10)] = [0n, PRICE];
    const gate = await gateWith(sessions, usage);

    const batch = selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 12 });

    expect(batch?.sessionIds.length).toBe(12);
  });

  it("puts a session near the end of its window ahead of a bigger one", async () => {
    const urgent = makeSession({ sessionId: 2n, expiresAt: BigInt(NOW) + 100n });
    const large = makeSession({ sessionId: 1n, expiresAt: BigInt(NOW) + 100_000n });
    const gate = await gateWith([urgent, large], { "2": [0n, PRICE], "1": [0n, 100n * PRICE] });

    const batch = selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 1 });

    expect(batch?.sessionIds).toEqual([2n]);
  });

  it("puts a revoked session ahead of a live one", async () => {
    const revoked = makeSession({ sessionId: 2n, revokedAt: BigInt(NOW) - 10n, expiresAt: BigInt(NOW) + 100_000n });
    const live = makeSession({ sessionId: 1n, expiresAt: BigInt(NOW) + 100_000n });
    const gate = await gateWith([revoked, live], { "2": [0n, PRICE], "1": [0n, 50n * PRICE] });

    const batch = selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 1 });

    expect(batch?.sessionIds).toEqual([2n]);
  });

  // Past `end + GRACE` the contract refuses the session, so retrying it would waste the batch slot
  // on usage that is already lost.
  it("drops a session past its settlement window", async () => {
    const gone = makeSession({ expiresAt: BigInt(NOW) - GRACE - 1n });
    const gate = await gateWith([gone], { "7": [0n, PRICE] });

    expect(selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 12 })).toBeNull();
  });

  it("drops a session the gate no longer holds, rather than settling blind", async () => {
    const gate = await gateWith([], { "7": [0n, PRICE] });

    expect(selectBatch({ gate, apiId: API_ID, graceSeconds: GRACE, nowSeconds: BigInt(NOW), maxBatch: 12 })).toBeNull();
  });
});

describe("when to settle early", () => {
  // The margin is measured against `end + GRACE`, not against expiry: a session that expired an
  // hour ago may still have most of its settlement window left.
  it("on a session inside the deadline margin", async () => {
    const session = makeSession({ expiresAt: BigInt(NOW) - GRACE + 700n });
    const gate = await gateWith([session], { "7": [0n, PRICE] });

    expect(shouldSettleNow({ gate, graceSeconds: GRACE, nowSeconds: BigInt(NOW), threshold: 1_000_000n })).toBe(true);
  });

  it("not on a session that merely expired, while its window is wide open", async () => {
    const session = makeSession({ expiresAt: BigInt(NOW) - 10n });
    const gate = await gateWith([session], { "7": [0n, PRICE] });

    expect(shouldSettleNow({ gate, graceSeconds: GRACE, nowSeconds: BigInt(NOW), threshold: 1_000_000n })).toBe(false);
  });

  it("on a revoke, because the seller has only the grace window left", async () => {
    const session = makeSession({ revokedAt: BigInt(NOW) - 10n, expiresAt: BigInt(NOW) + 100_000n });
    const gate = await gateWith([session], { "7": [0n, PRICE] });

    expect(shouldSettleNow({ gate, graceSeconds: GRACE, nowSeconds: BigInt(NOW), threshold: 1_000_000n })).toBe(true);
  });

  it("once unsettled usage passes the threshold", async () => {
    const session = makeSession({ expiresAt: BigInt(NOW) + 100_000n });
    const gate = await gateWith([session], { "7": [0n, 5_000n] });

    expect(shouldSettleNow({ gate, graceSeconds: GRACE, nowSeconds: BigInt(NOW), threshold: 5_000n })).toBe(true);
    expect(shouldSettleNow({ gate, graceSeconds: GRACE, nowSeconds: BigInt(NOW), threshold: 5_001n })).toBe(false);
  });

  it("not on a quiet gate", async () => {
    const gate = await gateWith([makeSession({ expiresAt: BigInt(NOW) + 100_000n })]);

    expect(shouldSettleNow({ gate, graceSeconds: GRACE, nowSeconds: BigInt(NOW), threshold: 1n })).toBe(false);
  });

  it("uses the margin the spec names", () => {
    expect(DEADLINE_MARGIN_SECONDS).toBe(900n);
  });
});

describe("the loop", () => {
  it("sends a batch and moves unsettled into reported", async () => {
    const gate = await gateWith([makeSession({ expiresAt: BigInt(NOW) + 100_000n })], { "7": [1_000n, 2_000n] });
    const sender = fakeSender();
    const loop = createSettlementLoop({ gate, sender, apiId: API_ID, graceSeconds: GRACE, now: () => NOW });

    const batch = await loop.runOnce();

    expect(batch?.cumulative).toEqual([3_000n]);
    expect(sender.sent.length).toBe(1);
    expect(gate.ledger.usageOf(7n)).toEqual({ reported: 3_000n, unsettled: 0n });
  });

  it("does nothing when there is nothing to send", async () => {
    const gate = await gateWith([makeSession()]);
    const sender = fakeSender();
    const loop = createSettlementLoop({ gate, sender, apiId: API_ID, graceSeconds: GRACE, now: () => NOW });

    expect(await loop.runOnce()).toBeNull();
    expect(sender.sent.length).toBe(0);
  });

  it("reads MAX_BATCH from the contract once, not on every attempt", async () => {
    const maxBatch = vi.fn(async () => 12);
    const gate = await gateWith([makeSession({ expiresAt: BigInt(NOW) + 100_000n })], { "7": [0n, PRICE] });
    const loop = createSettlementLoop({
      gate,
      sender: fakeSender({ maxBatch }),
      apiId: API_ID,
      graceSeconds: GRACE,
      now: () => NOW,
    });

    await loop.runOnce();
    gate.ledger.setUsage(7n, { reported: PRICE, unsettled: PRICE });
    await loop.runOnce();

    expect(maxBatch.mock.calls.length).toBe(1);
  });

  // The common failure over Nym is not a revert but never learning the outcome. The amounts stay
  // put, and the next attempt re-sends the same cumulative totals, which the contract treats as a
  // no-op if the first one landed.
  it("keeps the amounts when a send fails", async () => {
    const gate = await gateWith([makeSession({ expiresAt: BigInt(NOW) + 100_000n })], { "7": [1_000n, 2_000n] });
    const errors: unknown[] = [];
    const loop = createSettlementLoop({
      gate,
      sender: fakeSender({
        send: async () => {
          throw new Error("relayer down");
        },
      }),
      apiId: API_ID,
      graceSeconds: GRACE,
      now: () => NOW,
      onError: (error) => errors.push(error),
    });

    expect(await loop.runOnce()).toBeNull();
    expect(gate.ledger.usageOf(7n)).toEqual({ reported: 1_000n, unsettled: 2_000n });
    expect(errors.length).toBe(1);
  });

  it("reconciles against the chain when a failed batch had in fact landed", async () => {
    const session = makeSession({ expiresAt: BigInt(NOW) + 100_000n, spent: 1_000n });
    const source = fakeSource([session]);
    const statePath = join(await mkdtemp(join(tmpdir(), "nf-settle-")), "state.json");
    const gate = await createGate({
      chainId: CHAIN_ID,
      vault: VAULT,
      apiId: API_ID,
      publicOrigin: ORIGIN,
      upstreamUrl: "https://upstream.example.com/rpc",
      sessions: source,
      statePath,
      now: () => NOW,
      fetch: (async () => jsonResponse({ ok: true })) as unknown as typeof globalThis.fetch,
    });
    gate.ledger.setUsage(7n, { reported: 1_000n, unsettled: 2_000n });

    const loop = createSettlementLoop({
      gate,
      sender: fakeSender({
        send: async () => {
          // The transaction landed; the answer never came back.
          source.sessions = [makeSession({ expiresAt: BigInt(NOW) + 100_000n, spent: 3_000n })];
          throw new Error("timed out waiting for the receipt");
        },
      }),
      apiId: API_ID,
      graceSeconds: GRACE,
      now: () => NOW,
    });

    await loop.runOnce();

    // `reported` catches up to what the contract took, so the next batch does not re-send it.
    expect(gate.ledger.usageOf(7n)).toEqual({ reported: 3_000n, unsettled: 0n });
  });

  it("reports the hash of a batch that landed", async () => {
    const gate = await gateWith([makeSession({ expiresAt: BigInt(NOW) + 100_000n })], { "7": [0n, PRICE] });
    const settled: Array<[SettlementBatch, Hex]> = [];
    const loop = createSettlementLoop({
      gate,
      sender: fakeSender(),
      apiId: API_ID,
      graceSeconds: GRACE,
      now: () => NOW,
      onSettled: (batch, hash) => settled.push([batch, hash]),
    });

    await loop.runOnce();

    expect(settled[0]?.[1]).toBe(HASH);
  });

  it("stops when told to", async () => {
    const gate = await gateWith([makeSession({ expiresAt: BigInt(NOW) + 100_000n })], { "7": [0n, PRICE] });
    const sender = fakeSender();
    const loop = createSettlementLoop({
      gate,
      sender,
      apiId: API_ID,
      graceSeconds: GRACE,
      now: () => NOW,
      intervalMs: 1,
      pulseMs: 1,
    });

    loop.start();
    await vi.waitFor(() => expect(sender.sent.length).toBeGreaterThanOrEqual(1), { timeout: 1_000 });
    loop.stop();
    const atStop = sender.sent.length;
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(sender.sent.length).toBe(atStop);
  });
});

describe("the relayer's retry hint", () => {
  // Waiting what the relayer asks beats a backoff of our own, which would either hammer it or sit
  // idle through the grace window.
  it("is used when the error carries one", () => {
    // The SDK's own class, because a made-up error once agreed with a field the real one does not have.
    expect(retryAfterMs(new RelayerRequestFailedError("Too many requests", 429, { retryAfter: 12 }))).toBe(12_000);
    expect(retryAfterMs(new RelayerRequestFailedError("Too many requests", 429))).toBeNull();
    expect(retryAfterMs({ retryAfter: 0 })).toBeNull();
    expect(retryAfterMs(new Error("nope"))).toBeNull();
    expect(retryAfterMs(null)).toBeNull();
  });

  it("falls back to a doubling backoff that starts where the spec says", () => {
    expect(BACKOFF_START_MS).toBe(5_000);
  });
});

describe("a batch is checked before it costs anything", () => {
  it("refuses ids that are not strictly increasing", () => {
    expect(() => assertBatch({ apiId: API_ID, sessionIds: [2n, 2n], cumulative: [1n, 1n] })).toThrow(
      /strictly increasing/,
    );
    expect(() => assertBatch({ apiId: API_ID, sessionIds: [3n, 2n], cumulative: [1n, 1n] })).toThrow(
      /strictly increasing/,
    );
  });

  it("refuses a batch whose arrays disagree", () => {
    expect(() => assertBatch({ apiId: API_ID, sessionIds: [1n, 2n], cumulative: [1n] })).toThrow(/exactly one/);
  });

  it("refuses an empty batch", () => {
    expect(() => assertBatch({ apiId: API_ID, sessionIds: [], cumulative: [] })).toThrow(/not a settlement/);
  });

  it("accepts a well-formed one", () => {
    expect(() => assertBatch({ apiId: API_ID, sessionIds: [1n, 5n, 9n], cumulative: [1n, 2n, 3n] })).not.toThrow();
  });
});
