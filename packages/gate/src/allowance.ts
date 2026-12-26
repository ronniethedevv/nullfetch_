import { ceilingOn } from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";

/**
 * Per-session usage the gate holds between settlements.
 *
 * `reported` is what the last successful `settle` carried, `unsettled` is what has been served
 * since. The cumulative total the contract wants is the sum of the two. A call still waiting for its
 * answer is in neither: see `reserve`.
 */
export interface Usage {
  reported: bigint;
  unsettled: bigint;
}

export interface Reservation {
  readonly sessionId: bigint;
  readonly amount: bigint;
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
  /** Calls under way whose answer has not come. Held against the allowance, and owed by nobody yet. */
  readonly #waiting = new Map<string, bigint>();
  /** Where each reservation has got to. One given back is in neither, so giving it back twice is safe. */
  readonly #state = new WeakMap<Reservation, "waiting" | "owed">();
  /** Sessions a call has been taken for since this process started. */
  readonly #begun = new Set<string>();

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
   * What is left to spend on `day`: what the chain would let the session reach, less the greater of what
   * it has charged and what this gate has metered.
   *
   * `day` has to be the chain's, from a block already read. Everything served is settled in a later one, so
   * the chain is on that day or past it, and past it the ceiling is never lower. A gate that went by its own
   * clock could be a minute into a day the chain had not reached, and serve what the chain would not yet pay.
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
  public remaining(session: SessionRecord, day: number): bigint {
    return this.#left(session, ceilingOn(session, day));
  }

  /** Whether it is only the daily limit that stands in the way of a call `remaining` has no room for. */
  public canPayAnotherDay(session: SessionRecord, units = 1n): boolean {
    const price = session.pricePerCall * units;
    return price <= (session.dailyLimit ?? 0n) && this.#left(session, session.setAside ?? 0n) >= price;
  }

  #left(session: SessionRecord, ceiling: bigint): bigint {
    const spent = session.spent ?? 0n;
    const usage = this.usageOf(session.sessionId);
    const settled = spent > usage.reported ? spent : usage.reported;
    const used = settled + usage.unsettled + (this.#waiting.get(session.sessionId.toString(10)) ?? 0n);
    return used >= ceiling ? 0n : ceiling - used;
  }

  /** How many more calls at the listing's price this session can pay for right now. */
  public callsLeft(session: SessionRecord, day: number): bigint {
    if (session.pricePerCall === 0n) return 0n;
    return this.remaining(session, day) / session.pricePerCall;
  }

  /**
   * Takes one call's price out of the allowance, or returns null when there is not enough.
   *
   * It is held, not owed: `owe` says it was earned, once there is an answer to pay for. A settlement
   * can run at any moment, and what it carries to the chain nothing brings back. Counted as owed from
   * the start, a call that was still waiting when one ran, and then failed, was paid for.
   *
   * `units` is what the route costs as a multiple of the session's price. The chain never sees it:
   * what settles is one encrypted total, clamped to the daily limit and the set-aside, however the
   * calls in it were priced.
   *
   * No await between the read and the write, so two requests in flight can never both pass on the
   * same headroom.
   */
  public reserve(session: SessionRecord, day: number, units = 1n): Reservation | null {
    const price = session.pricePerCall * units;
    if (price <= 0n) return null;
    this.startFrom(session);
    if (this.remaining(session, day) < price) return null;

    const reservation = { sessionId: session.sessionId, amount: price };
    this.#begun.add(session.sessionId.toString(10));
    this.#hold(session.sessionId, price);
    this.#state.set(reservation, "waiting");
    return reservation;
  }

  /**
   * Starts a session's count from what the chain has charged, as long as no call has been taken for it here.
   *
   * What the chain has then and this does not is what the process before this one settled: it was stopped before it
   * could write that down, or its file is gone. Left alone, the calls served from here on would add up to totals the
   * chain has already taken, and the seller would be paid for none of them until they passed those. After the first
   * call this does nothing, because it could not tell a call served since from one that was settled before.
   */
  public startFrom(session: SessionRecord): void {
    if (session.spent === undefined || this.#begun.has(session.sessionId.toString(10))) return;
    this.reconcile(session.sessionId, session.spent);
  }

  /** The answer came and is one the buyer pays for. From here a settlement may carry it. */
  public owe(reservation: Reservation): void {
    if (this.#state.get(reservation) !== "waiting") return;
    this.#state.set(reservation, "owed");
    this.#hold(reservation.sessionId, -reservation.amount);
    const usage = this.usageOf(reservation.sessionId);
    this.setUsage(reservation.sessionId, { ...usage, unsettled: usage.unsettled + reservation.amount });
  }

  /** Gives a reservation back. One already owed comes off what has not been settled yet. */
  public release(reservation: Reservation): void {
    const state = this.#state.get(reservation);
    this.#state.delete(reservation);
    if (state === "waiting") this.#hold(reservation.sessionId, -reservation.amount);
    if (state !== "owed") return;
    const usage = this.usageOf(reservation.sessionId);
    const unsettled = usage.unsettled > reservation.amount ? usage.unsettled - reservation.amount : 0n;
    this.setUsage(reservation.sessionId, { reported: usage.reported, unsettled });
  }

  #hold(sessionId: bigint, amount: bigint): void {
    const key = sessionId.toString(10);
    const total = (this.#waiting.get(key) ?? 0n) + amount;
    if (total === 0n) this.#waiting.delete(key);
    else this.#waiting.set(key, total);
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
