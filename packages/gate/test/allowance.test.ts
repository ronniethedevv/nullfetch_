import { describe, expect, it } from "vitest";
import { AllowanceLedger } from "../src/allowance.ts";
import { isSettleable, sessionEnd } from "../src/sessions.ts";
import { makeSession } from "./helpers.ts";

const GRACE = 7_200n;

describe("remaining", () => {
  it("is the set-aside less what the chain charged and what this process has served", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 10_000n, spent: 2_000n });
    ledger.setUsage(session.sessionId, { reported: 2_000n, unsettled: 3_000n });

    expect(ledger.remaining(session)).toBe(5_000n);
    expect(ledger.callsLeft(session)).toBe(5n);
  });

  it("never goes below zero, even if the chain charged more than the gate knows about", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 1_000n, spent: 4_000n });

    expect(ledger.remaining(session)).toBe(0n);
    expect(ledger.callsLeft(session)).toBe(0n);
  });

  it("treats an undecrypted session as having nothing, rather than guessing", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: undefined, spent: undefined });

    expect(ledger.remaining(session)).toBe(0n);
    expect(ledger.reserve(session)).toBeNull();
  });

  // The window between a batch going out and the chain confirming it. `markSettled` runs on
  // broadcast, so `reported` is a whole batch ahead of the decrypted `spent` until a later poll
  // sees the `Settled` event. Counting only `spent + unsettled` here gave the session its entire
  // allowance back, and the contract's clamp meant the seller served those calls for nothing.
  it("counts a settlement that has been sent but not yet confirmed on chain", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 5_000n, spent: 0n, pricePerCall: 1_000n });

    // Five calls served and metered, then the batch goes out.
    for (let call = 0; call < 5; call += 1) expect(ledger.reserve(session)).not.toBeNull();
    expect(ledger.remaining(session)).toBe(0n);
    ledger.markSettled(session.sessionId, ledger.cumulative(session.sessionId));

    // `spent` is still the pre-settlement value, because the transaction has not mined.
    expect(ledger.remaining(session)).toBe(0n);
    expect(ledger.callsLeft(session)).toBe(0n);
    expect(ledger.reserve(session)).toBeNull();
  });

  // A fresh process meets a session the chain has already charged: `reported` starts at zero, so
  // this process's own metering has to be added to the chain's figure, not compared with it.
  it("adds this process's metering on top of what the chain already charged", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 10_000n, spent: 9_000n, pricePerCall: 1_000n });

    expect(ledger.remaining(session)).toBe(1_000n);
    expect(ledger.reserve(session)).not.toBeNull();
    expect(ledger.remaining(session)).toBe(0n);
    expect(ledger.reserve(session)).toBeNull();
  });
});

describe("reservations", () => {
  it("take one call's price and give it back on release", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 3_000n, spent: 0n });

    const first = ledger.reserve(session);
    expect(first).not.toBeNull();
    expect(ledger.remaining(session)).toBe(2_000n);

    ledger.release(first!);
    expect(ledger.remaining(session)).toBe(3_000n);
  });

  // What a settlement carries to the chain, nothing brings back. One that ran while a call was still
  // waiting for its answer used to carry that call too, and it was paid for even if it then failed.
  it("are owed only once there is an answer to pay for", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 3_000n });
    const failing = ledger.reserve(session)!;
    const answered = ledger.reserve(session)!;

    expect(ledger.cumulative(session.sessionId)).toBe(0n);
    ledger.owe(answered);
    expect(ledger.cumulative(session.sessionId)).toBe(1_000n);
    expect(ledger.remaining(session)).toBe(1_000n);

    ledger.markSettled(session.sessionId, 1_000n);
    ledger.release(failing);
    expect(ledger.usageOf(session.sessionId)).toEqual({ reported: 1_000n, unsettled: 0n });
    expect(ledger.remaining(session)).toBe(2_000n);
  });

  it("are owed once, and not after being given back", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession();
    const [first, second] = [ledger.reserve(session)!, ledger.reserve(session)!];

    ledger.owe(first);
    ledger.owe(first);
    ledger.release(second);
    ledger.owe(second);

    expect(ledger.usageOf(session.sessionId).unsettled).toBe(1_000n);
    expect(ledger.remaining(session)).toBe(9_000n);
  });

  // The rule is that the gate never has more calls in flight for a session than
  // floor(remaining / pricePerCall). Over Nym a request takes seconds, so an agent firing calls in
  // parallel would otherwise pass the same check many times over.
  it("stop at exactly the number of calls the allowance covers", () => {
    const ledger = new AllowanceLedger();
    const session = makeSession({ setAside: 3_500n, spent: 0n });

    const taken = [];
    for (let i = 0; i < 10; i += 1) {
      const reservation = ledger.reserve(session);
      if (reservation !== null) taken.push(reservation);
    }

    expect(taken.length).toBe(3);
    expect(ledger.remaining(session)).toBe(500n);
  });

  it("refuse a session whose price is zero, which no call could ever meter", () => {
    const ledger = new AllowanceLedger();
    expect(ledger.reserve(makeSession({ pricePerCall: 0n }))).toBeNull();
    expect(ledger.callsLeft(makeSession({ pricePerCall: 0n }))).toBe(0n);
  });

  // A long stream can break off after a settlement has carried its charge to the chain.
  it("does not take back what has already been settled", () => {
    const ledger = new AllowanceLedger();
    const reservation = ledger.reserve(makeSession());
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
    const reservation = ledger.reserve(session)!;

    ledger.release(reservation);
    ledger.release(reservation);
    expect(ledger.remaining(session)).toBe(2_000n);

    const owed = ledger.reserve(session)!;
    ledger.owe(owed);
    ledger.release(owed);
    ledger.release(owed);
    expect(ledger.remaining(session)).toBe(2_000n);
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
    ledger.reserve(makeSession({ setAside: 100_000n, spent: 4_000n }));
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
