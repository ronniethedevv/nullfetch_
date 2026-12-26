import { describe, expect, it } from "vitest";
import { AllowanceLedger } from "../src/allowance.ts";
import { ceilingOn, isSettleable, sessionEnd } from "../src/sessions.ts";
import type { SessionRecord } from "../src/sessions.ts";
import { makeSession, TODAY } from "./helpers.ts";

const GRACE = 7_200n;

/** The contract's rule, as `NullFetchVault._charge` has it: what one settlement makes of a session. */
function settle(session: SessionRecord, day: number, total: bigint): void {
  const least = (...values: bigint[]) => values.reduce((a, b) => (a < b ? a : b));
  if (session.day !== day) {
    session.dayCeiling = least(session.spent! + session.dailyLimit!, session.setAside!);
    session.day = day;
  }
  const allowed = least(total, session.dayCeiling!);
  if (allowed > session.spent!) session.spent = allowed;
}

describe("the daily limit", () => {
  it("is what the contract would let the session reach that day", () => {
    const session = makeSession({ setAside: 10_000n, spent: 1_000n, dailyLimit: 3_000n, dayCeiling: 3_000n });
    expect(ceilingOn(session, TODAY)).toBe(3_000n);
    expect(ceilingOn(session, TODAY + 1)).toBe(4_000n);
    expect(ceilingOn(session, TODAY + 9)).toBe(4_000n);
    expect(ceilingOn({ ...session, spent: 9_000n }, TODAY + 1)).toBe(10_000n);
  });

  // The day comes from one block and the session from another, which can be a later one.
  it("is not counted twice when the session is already on the day after", () => {
    const session = makeSession({ setAside: 10_000n, spent: 4_000n, dailyLimit: 3_000n, dayCeiling: 5_000n });
    expect(ceilingOn(session, TODAY - 1)).toBe(5_000n);
  });

  // The promise to a seller: whatever is served is paid, however days, settlements and late readings fall.
  it("never lets a call through that the contract would not pay for", () => {
    let seed = 7;
    const below = (limit: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    let served = 0;
    for (let run = 0; run < 400; run += 1) {
      const ledger = new AllowanceLedger();
      const setAside = BigInt(below(30) + 1) * 500n;
      const limit = BigInt(below(12) + 1) * 500n;
      const daily = limit < setAside ? limit : setAside;
      const onChain = makeSession({ setAside, dailyLimit: daily, dayCeiling: daily });
      // What the gate has read of it, which can be old.
      let read = { ...onChain };
      let day = TODAY;
      let seen = day;
      for (let step = 0; step < 60; step += 1) {
        const move = below(10);
        if (move < 6) {
          const taken = ledger.reserve(read, seen, BigInt(below(3) + 1));
          if (taken !== null) {
            ledger.owe(taken);
            served += 1;
          }
        } else if (move === 6) {
          day += below(3);
        } else if (move === 7) {
          // A block is read before anything in it is known, and never one from the future.
          seen = day;
        } else if (move === 8) {
          read = { ...onChain };
        } else {
          const total = ledger.cumulative(7n);
          settle(onChain, day, total);
          expect(onChain.spent, `run ${run}, step ${step}`).toBe(total);
          ledger.markSettled(7n, total);
        }
      }
    }
    expect(served).toBeGreaterThan(1_000);
  });
});

describe("remaining", () => {
  it("is the set-aside less what the chain charged and what this process has served", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 10_000n, spent: 2_000n });
    ledger.setUsage(session.sessionId, { reported: 2_000n, unsettled: 3_000n });

    expect(ledger.remaining(session, TODAY)).toBe(5_000n);
    expect(ledger.callsLeft(session, TODAY)).toBe(5n);
  });

  it("never goes below zero, even if the chain charged more than the gate knows about", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 1_000n, spent: 4_000n });

    expect(ledger.remaining(session, TODAY)).toBe(0n);
    expect(ledger.callsLeft(session, TODAY)).toBe(0n);
  });

  it("treats an undecrypted session as having nothing, rather than guessing", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: undefined, spent: undefined });

    expect(ledger.remaining(session, TODAY)).toBe(0n);
    expect(ledger.reserve(session, TODAY)).toBeNull();
  });

  // The window between a batch going out and the chain confirming it. `markSettled` runs on
  // broadcast, so `reported` is a whole batch ahead of the decrypted `spent` until a later poll
  // sees the `Settled` event. Counting only `spent + unsettled` here gave the session its entire
  // allowance back, and the contract's clamp meant the seller served those calls for nothing.
  it("counts a settlement that has been sent but not yet confirmed on chain", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 5_000n, spent: 0n, pricePerCall: 1_000n });

    // Five calls served and metered, then the batch goes out.
    for (let call = 0; call < 5; call += 1) expect(ledger.reserve(session, TODAY)).not.toBeNull();
    expect(ledger.remaining(session, TODAY)).toBe(0n);
    ledger.markSettled(session.sessionId, ledger.cumulative(session.sessionId));

    // `spent` is still the pre-settlement value, because the transaction has not mined.
    expect(ledger.remaining(session, TODAY)).toBe(0n);
    expect(ledger.callsLeft(session, TODAY)).toBe(0n);
    expect(ledger.reserve(session, TODAY)).toBeNull();
  });

  // A fresh process meets a session the chain has already charged: `reported` starts at zero, so
  // this process's own metering has to be added to the chain's figure, not compared with it.
  it("adds this process's metering on top of what the chain already charged", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 10_000n, spent: 9_000n, pricePerCall: 1_000n });

    expect(ledger.remaining(session, TODAY)).toBe(1_000n);
    expect(ledger.reserve(session, TODAY)).not.toBeNull();
    expect(ledger.remaining(session, TODAY)).toBe(0n);
    expect(ledger.reserve(session, TODAY)).toBeNull();
  });
});

describe("reservations", () => {
  it("take one call's price and give it back on release", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 3_000n, spent: 0n });

    const first = ledger.reserve(session, TODAY);
    expect(first).not.toBeNull();
    expect(ledger.remaining(session, TODAY)).toBe(2_000n);

    ledger.release(first!);
    expect(ledger.remaining(session, TODAY)).toBe(3_000n);
  });

  // What a settlement carries to the chain, nothing brings back. One that ran while a call was still
  // waiting for its answer used to carry that call too, and it was paid for even if it then failed.
  it("are owed only once there is an answer to pay for", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 3_000n });
    const failing = ledger.reserve(session, TODAY)!;
    const answered = ledger.reserve(session, TODAY)!;

    expect(ledger.cumulative(session.sessionId)).toBe(0n);
    ledger.owe(answered);
    expect(ledger.cumulative(session.sessionId)).toBe(1_000n);
    expect(ledger.remaining(session, TODAY)).toBe(1_000n);

    ledger.markSettled(session.sessionId, 1_000n);
    ledger.release(failing);
    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 1_000n, unsettled: 0n });
    expect(ledger.remaining(session, TODAY)).toBe(2_000n);
  });

  it("are owed once, and not after being given back", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    const [first, second] = [ledger.reserve(session, TODAY)!, ledger.reserve(session, TODAY)!];

    ledger.owe(first);
    ledger.owe(first);
    ledger.release(second);
    ledger.owe(second);

    expect(ledger.usageOf(session.sessionId).unsettled).toBe(1_000n);
    expect(ledger.remaining(session, TODAY)).toBe(9_000n);
  });

  // The rule is that the gate never has more calls in flight for a session than
  // floor(remaining / pricePerCall). Over Nym a request takes seconds, so an agent firing calls in
  // parallel would otherwise pass the same check many times over.
  it("stop at exactly the number of calls the allowance covers", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 3_500n, spent: 0n });

    const taken = [];
    for (let i = 0; i < 10; i += 1) {
      const reservation = ledger.reserve(session, TODAY);
      if (reservation !== null) taken.push(reservation);
    }

    expect(taken.length).toBe(3);
    expect(ledger.remaining(session, TODAY)).toBe(500n);
  });

  it("refuse a session whose price is zero, which no call could ever meter", () => {
    const ledger = new AllowanceLedger();
    expect(ledger.reserve(makeSession({ pricePerCall: 0n }), TODAY)).toBeNull();
    expect(ledger.callsLeft(makeSession({ pricePerCall: 0n }), TODAY)).toBe(0n);
  });

  // A long stream can break off after a settlement has carried its charge to the chain.
  it("does not take back what has already been settled", () => {
    const ledger = new AllowanceLedger();
    const reservation = ledger.reserve(makeSession(), TODAY);
    if (reservation === null) throw new Error("expected a reservation");
    ledger.owe(reservation);
    const settled = ledger.cumulative(reservation.sessionId);
    ledger.markSettled(reservation.sessionId, settled);
    ledger.release(reservation);
    expect(ledger.usageOf(reservation.sessionId)).toEqual({ reported: settled, unsettled: 0n });
  });

  it("cannot be released twice into free headroom", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 2_000n });
    const reservation = ledger.reserve(session, TODAY)!;

    ledger.release(reservation);
    ledger.release(reservation);
    expect(ledger.remaining(session, TODAY)).toBe(2_000n);

    const owed = ledger.reserve(session, TODAY)!;
    ledger.owe(owed);
    ledger.release(owed);
    ledger.release(owed);
    expect(ledger.remaining(session, TODAY)).toBe(2_000n);
    expect(ledger.usageOf(session.sessionId).unsettled).toBe(0n);
  });
});

describe("settlement bookkeeping", () => {
  it("sends a cumulative total, so a resubmission charges nothing", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    ledger.setUsage(session.sessionId, { reported: 4_000n, unsettled: 2_000n });

    expect(ledger.cumulative(session.sessionId)).toBe(6_000n);
  });

  it("moves settled usage out of unsettled once a batch lands", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    ledger.setUsage(session.sessionId, { reported: 4_000n, unsettled: 2_000n });

    ledger.markSettled(session.sessionId, 6_000n);

    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 6_000n, unsettled: 0n });
  });

  it("keeps usage served during a settlement, which the batch did not carry", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    ledger.setUsage(session.sessionId, { reported: 4_000n, unsettled: 2_000n });

    // One more call was served after the batch was built.
    ledger.reserve(makeSession({ setAside: 100_000n, spent: 4_000n }), TODAY);
    ledger.setUsage(session.sessionId, { reported: 4_000n, unsettled: 3_000n });
    ledger.markSettled(session.sessionId, 6_000n);

    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 6_000n, unsettled: 1_000n });
  });

  // The common failure over Nym with a rate-limited relayer is not a revert but never learning the
  // outcome. Reconciling against the decrypted `spent` before a retry is what stops the gate
  // re-sending totals the contract has already taken.
  it("reconciles reported upward when a settlement landed unseen", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    ledger.setUsage(session.sessionId, { reported: 4_000n, unsettled: 2_000n });

    ledger.reconcile(session.sessionId, 6_000n);

    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 6_000n, unsettled: 0n });
  });

  it("leaves reported alone when the chain is behind, which means nothing landed", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    ledger.setUsage(session.sessionId, { reported: 4_000n, unsettled: 2_000n });

    ledger.reconcile(session.sessionId, 3_000n);

    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 4_000n, unsettled: 2_000n });
  });
});

describe("a count that starts from the chain", () => {
  /** What the seller is paid for calls served from here on, whatever this process knew at the start. */
  function paidFor(calls: number, session: SessionRecord): bigint {
    const ledger = new AllowanceLedger();
    const before = session.spent!;
    for (let call = 0; call < calls; call += 1) ledger.owe(ledger.reserve(session, TODAY)!);
    settle(session, TODAY, ledger.cumulative(session.sessionId));
    return session.spent! - before;
  }

  it("pays for every call after the count was lost, and for none twice", () => {
    expect(paidFor(3, makeSession({ spent: 0n }))).toBe(3_000n);
    expect(paidFor(3, makeSession({ spent: 5_000n }))).toBe(3_000n);
    expect(paidFor(1, makeSession({ spent: 9_000n }))).toBe(1_000n);
  });

  it("takes what the chain has for what was settled before, until the first call", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ spent: 2_000n });
    ledger.setUsage(session.sessionId, { reported: 1_000n, unsettled: 3_000n });
    ledger.startFrom(session);
    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 2_000n, unsettled: 2_000n });
    session.spent = 4_000n;
    ledger.startFrom(session);
    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 4_000n, unsettled: 0n });
  });

  // The process before this one can have sent a settlement that lands now. It paid for older calls than these.
  it("does not take a call it has served since for one that was settled before", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ spent: 0n });
    ledger.owe(ledger.reserve(session, TODAY)!);
    session.spent = 1_000n;
    ledger.startFrom(session);

    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 0n, unsettled: 1_000n });
  });

  it("is left alone while what the chain has cannot be read", () => {
    const ledger = new AllowanceLedger();
    ledger.startFrom(makeSession({ spent: undefined }));
    expect(ledger.sessionIds()).toEqual([]);
  });
});

describe("session timing mirrors the contract", () => {
  it("ends at expiry when there is no revoke", () => {
    expect(sessionEnd(makeSession({ expiresAt: 1_000n }))).toBe(1_000n);
  });

  it("ends at the revoke when that came first", () => {
    expect(sessionEnd(makeSession({ expiresAt: 1_000n, revokedAt: 400n }))).toBe(400n);
  });

  it("ignores a revoke recorded after expiry, as the contract's min does", () => {
    expect(sessionEnd(makeSession({ expiresAt: 1_000n, revokedAt: 1_500n }))).toBe(1_000n);
  });

  it("stays settleable up to and including end plus grace", () => {
    const session = makeSession({ expiresAt: 1_000n });

    expect(isSettleable(session, 1_000n + GRACE, GRACE)).toBe(true);
    expect(isSettleable(session, 1_000n + GRACE + 1n, GRACE)).toBe(false);
  });

  it("is never settleable once closed", () => {
    expect(isSettleable(makeSession({ closed: true, expiresAt: 1_000n }), 1_000n, GRACE)).toBe(false);
  });
});
