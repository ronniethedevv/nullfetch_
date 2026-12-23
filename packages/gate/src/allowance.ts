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
   * What is left to spend: the set-aside less the greater of what the chain has charged and what
   * this gate has metered.
   *
   * The two books have to be compared rather than added. `spent` comes from the chain and lags:
   * `markSettled` runs when a batch is *broadcast*, not when it mines, so from that moment until
   * the transaction lands, a later poll sees the `Settled` event and the relayer returns a fresh
   * `spent`, the gate's `reported` is ahead of the chain's `spent` by a whole batch. The earlier
   * form of this, `spent + unsettled`, ignored `reported` entirely, so in that window it handed the
   * session its whole allowance back: a caller that hit 402, waited for the public `Settled` event
   * and called again got a second set-aside's worth of calls, and the contract's clamp meant the
   * seller was paid for neither. The buyer is never overcharged by it (I2 holds on chain), but the
   * seller serves up to twice what was paid for, which is the exact failure the reserve-before-
   * dispatch rule exists to prevent.
   *
   * The maximum is taken over `spent` and `reported` only, and `unsettled` is then added on top.
   * Comparing against `reported + unsettled` instead looks more accurate and is wrong: on a fresh
   * process `reported` starts at zero while the chain may already have charged a previous run's
   * usage, so this process's own `unsettled` has to be added to the chain's figure rather than
   * compared with it. A gate test for exactly that case catches the mistake.
   *
   * Where a settlement landed without the gate learning the outcome, `spent` is ahead of `reported`
   * and this over-counts that batch until `reconcile` runs. That direction refuses calls the buyer
   * could afford for a few seconds, which is the safe way to be wrong here.
   */
  public remaining(session: SessionRecord): bigint {
    const setAside = session.setAside ?? 0n;
    const spent = session.spent ?? 0n;
    const usage = this.usageOf(session.sessionId);
    const settled = spent > usage.reported ? spent : usage.reported;
    const used = settled + usage.unsettled;
    return used >= setAside ? 0n : setAside - used;
  }

  /** How many more calls at the listing's price this session can pay for right now. */
  public callsLeft(session: SessionRecord): bigint {
    if (session.pricePerCall === 0n) return 0n;
    return this.remaining(session) / session.pricePerCall;
  }

  /**
   * Takes one call's price out of the allowance, or returns null when there is not enough.
   *
   * `units` is what the route costs as a multiple of the session's price. The chain never sees it:
   * what settles is one encrypted total, clamped to the set-aside, however the calls in it were
   * priced.
   *
   * No await between the read and the write, so two requests in flight can never both pass on the
   * same headroom.
   */
  public reserve(session: SessionRecord, units = 1n): Reservation | null {
    const price = session.pricePerCall * units;
    if (price <= 0n) return null;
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
