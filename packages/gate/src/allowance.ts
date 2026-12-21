import type { SessionRecord } from "./sessions.ts";

/**
 * Per-session usage the gate holds between settlements.
 *
 * `reported` is what the last successful `settle` carried, `unsettled` is what has been served
 * since. The cumulative total the contract wants is the sum of the two.
 */
export interface Usage {
  reported: bigint;
  unsettled: bigint;
}

export interface Reservation {
  sessionId: bigint;
  amount: bigint;
}

/**
 * The gate's view of what a session may still spend.
 *
 * Reservations are taken before a request is dispatched and released if it never reached the
 * upstream. Checking the allowance, serving, and only then metering would let concurrent requests
 * all pass the same check: over Nym a request takes seconds, so that window is wide enough for an
 * agent firing calls in parallel to overrun the set-aside by accident. The contract clamps the
 * charge, so every call past the first would be served free at the seller's expense.
 *
 * Every method here is synchronous and does its read and its write with no await in between, which
 * is what a per-session lock means in a single-threaded runtime. Adding an await inside `reserve`
 * would reopen exactly the race it exists to close.
 */
export class AllowanceLedger {
  readonly #usage = new Map<string, Usage>();

  public usageOf(sessionId: bigint): Usage {
    return this.#usage.get(sessionId.toString(10)) ?? { reported: 0n, unsettled: 0n };
  }

  public setUsage(sessionId: bigint, usage: Usage): void {
    this.#usage.set(sessionId.toString(10), { reported: usage.reported, unsettled: usage.unsettled });
  }

  public sessionIds(): bigint[] {
    return [...this.#usage.keys()].map((key) => BigInt(key));
  }

  /** The cumulative total `settle` should carry for this session. */
  public cumulative(sessionId: bigint): bigint {
    const usage = this.usageOf(sessionId);
    return usage.reported + usage.unsettled;
  }

  /**
   * What is left to spend, by the gate's own books.
   *
   * `spent` comes from the chain and `unsettled` from this process. They do not overlap: `reported`
   * is only moved into place after a settlement lands, and it is reconciled against the decrypted
   * `spent` before any retry.
   */
  public remaining(session: SessionRecord): bigint {
    const setAside = session.setAside ?? 0n;
    const spent = session.spent ?? 0n;
    const unsettled = this.usageOf(session.sessionId).unsettled;
    const used = spent + unsettled;
    return used >= setAside ? 0n : setAside - used;
  }

  /** How many more calls this session can pay for right now. */
  public callsLeft(session: SessionRecord): bigint {
    if (session.pricePerCall === 0n) return 0n;
    return this.remaining(session) / session.pricePerCall;
  }

  /**
   * Takes one call's price out of the allowance, or returns null when there is not enough.
   *
   * No await between the read and the write, so two requests in flight can never both pass on the
   * same headroom.
   */
  public reserve(session: SessionRecord): Reservation | null {
    const price = session.pricePerCall;
    if (price === 0n) return null;
    if (this.remaining(session) < price) return null;

    const usage = this.usageOf(session.sessionId);
    this.setUsage(session.sessionId, { reported: usage.reported, unsettled: usage.unsettled + price });
    return { sessionId: session.sessionId, amount: price };
  }

  /** Gives a reservation back, for a request that never reached the upstream. */
  public release(reservation: Reservation): void {
    const usage = this.usageOf(reservation.sessionId);
    const unsettled = usage.unsettled > reservation.amount ? usage.unsettled - reservation.amount : 0n;
    this.setUsage(reservation.sessionId, { reported: usage.reported, unsettled });
  }

  /** Moves a settled amount from unsettled into reported, after `settle` lands. */
  public markSettled(sessionId: bigint, cumulative: bigint): void {
    const usage = this.usageOf(sessionId);
    const settledNow = cumulative - usage.reported;
    const unsettled = usage.unsettled > settledNow ? usage.unsettled - settledNow : 0n;
    this.setUsage(sessionId, { reported: cumulative, unsettled });
  }

  /**
   * Brings `reported` back in line with what the chain says.
   *
   * Called before any settlement retry. If an earlier attempt landed without the gate learning the
   * outcome, which is the common failure over Nym with a rate-limited relayer, `reported` is behind
   * and a retry built on it would re-send totals the contract has already taken.
   */
  public reconcile(sessionId: bigint, spentOnChain: bigint): void {
    const usage = this.usageOf(sessionId);
    if (spentOnChain <= usage.reported) return;
    const advanced = spentOnChain - usage.reported;
    const unsettled = usage.unsettled > advanced ? usage.unsettled - advanced : 0n;
    this.setUsage(sessionId, { reported: spentOnChain, unsettled });
  }
}
