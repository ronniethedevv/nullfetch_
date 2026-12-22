import type { Hex } from "viem";
import type { Gate } from "./gate.ts";
import { isSettleable, sessionEnd } from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";

/** Seconds before `end + GRACE` at which a session must be settled whatever else is pending. */
export const DEADLINE_MARGIN_SECONDS = 900n;
/** Milliseconds between settlement attempts when nothing forces one sooner. */
export const DEFAULT_SETTLE_INTERVAL_MS = 120_000;
/** First backoff after a failure. Doubles, capped. */
export const BACKOFF_START_MS = 5_000;
export const BACKOFF_CAP_MS = 300_000;

/** One batch, as the contract takes it: ids strictly increasing, one cumulative total each. */
export interface SettlementBatch {
  apiId: bigint;
  sessionIds: bigint[];
  /** The total metered since each session opened, not a delta. */
  cumulative: bigint[];
}

/** Sends a batch on chain. The viem settler implements this; tests pass a fake. */
export interface BatchSender {
  send(batch: SettlementBatch): Promise<Hex>;
  /** `MAX_BATCH()` read from the contract, so the gate never carries its own copy. */
  maxBatch(): Promise<number>;
}

export interface SettlementOptions {
  gate: Gate;
  sender: BatchSender;
  apiId: bigint;
  /** `GRACE` in seconds, as the contract defines it. */
  graceSeconds: bigint;
  /** Settle early once unsettled usage across all sessions passes this. */
  threshold?: bigint;
  intervalMs?: number;
  /** How often the loop looks for a reason to settle early. Defaults to 5,000 ms. */
  pulseMs?: number;
  /** Unix seconds. Injectable so tests do not depend on the clock. */
  now?: () => number;
  onError?: (error: unknown) => void;
  onSettled?: (batch: SettlementBatch, hash: Hex) => void;
}

/** Why a session is in a batch. Ordering, not something the contract sees. */
type Urgency = "deadline" | "revoked" | "threshold";

interface Candidate {
  session: SessionRecord;
  cumulative: bigint;
  unsettled: bigint;
  urgency: Urgency;
  deadline: bigint;
}

/**
 * Chooses what to settle now.
 *
 * Order of urgency: a session running out of settlement window, then a revoked one, then whatever
 * has the most unsettled usage. A session past `end + GRACE` is dropped, not retried: the contract
 * would refuse it and the usage is already lost.
 *
 * The ids come back strictly increasing, which the contract requires: it uses that both to dedupe
 * and to bound the loop, and a duplicate id with a cached remaining would push `spent` past the
 * set-aside.
 */
export function selectBatch(options: {
  gate: Gate;
  apiId: bigint;
  graceSeconds: bigint;
  nowSeconds: bigint;
  maxBatch: number;
}): SettlementBatch | null {
  const candidates: Candidate[] = [];

  for (const sessionId of options.gate.ledger.sessionIds()) {
    const usage = options.gate.ledger.usageOf(sessionId);
    if (usage.unsettled === 0n) continue;

    const session = options.gate.session(sessionId);
    // A session the gate no longer holds cannot be checked against its window, and settling blind
    // would be a guess about someone else's state.
    if (session === undefined) continue;
    if (!isSettleable(session, options.nowSeconds, options.graceSeconds)) continue;

    const deadline = sessionEnd(session) + options.graceSeconds;
    const urgency: Urgency =
      deadline - options.nowSeconds <= DEADLINE_MARGIN_SECONDS
        ? "deadline"
        : session.revokedAt !== 0n
          ? "revoked"
          : "threshold";

    candidates.push({
      session,
      cumulative: options.gate.ledger.cumulative(sessionId),
      unsettled: usage.unsettled,
      urgency,
      deadline,
    });
  }

  if (candidates.length === 0) return null;

  const rank: Record<Urgency, number> = { deadline: 0, revoked: 1, threshold: 2 };
  candidates.sort((left, right) => {
    if (rank[left.urgency] !== rank[right.urgency]) return rank[left.urgency] - rank[right.urgency];
    if (left.deadline !== right.deadline) return left.deadline < right.deadline ? -1 : 1;
    if (left.unsettled !== right.unsettled) return left.unsettled > right.unsettled ? -1 : 1;
    return left.session.sessionId < right.session.sessionId ? -1 : 1;
  });

  const chosen = candidates.slice(0, Math.max(1, options.maxBatch));
  chosen.sort((left, right) => (left.session.sessionId < right.session.sessionId ? -1 : 1));

  return {
    apiId: options.apiId,
    sessionIds: chosen.map((entry) => entry.session.sessionId),
    cumulative: chosen.map((entry) => entry.cumulative),
  };
}

/** Whether something forces a settlement before the interval is up. */
export function shouldSettleNow(options: {
  gate: Gate;
  graceSeconds: bigint;
  nowSeconds: bigint;
  threshold: bigint;
}): boolean {
  let total = 0n;
  for (const sessionId of options.gate.ledger.sessionIds()) {
    const usage = options.gate.ledger.usageOf(sessionId);
    if (usage.unsettled === 0n) continue;
    total += usage.unsettled;

    const session = options.gate.session(sessionId);
    if (session === undefined) continue;
    if (!isSettleable(session, options.nowSeconds, options.graceSeconds)) continue;

    // Running out of window, or revoked: the buyer has cut the session off and the seller has only
    // the grace window left to charge for what it served.
    const deadline = sessionEnd(session) + options.graceSeconds;
    if (deadline - options.nowSeconds <= DEADLINE_MARGIN_SECONDS) return true;
    if (session.revokedAt !== 0n) return true;
  }

  return options.threshold > 0n && total >= options.threshold;
}

export interface SettlementLoop {
  /** Builds and sends one batch. Returns what it sent, or null when there was nothing to send. */
  runOnce(): Promise<SettlementBatch | null>;
  start(): void;
  stop(): void;
}

/**
 * The settlement loop.
 *
 * Settlement is idempotent because every total is cumulative, so a resubmission charges zero. That
 * matters because the common failure over Nym, with a rate-limited relayer and a public RPC, is
 * not a revert but never learning the outcome. With deltas, an honest gate that retried would
 * charge the buyer twice for the same calls.
 *
 * Before any retry the gate reconciles `reported` against the decrypted `spent`, so a batch that
 * landed unseen is not re-sent on top of totals the contract has already taken.
 */
export function createSettlementLoop(options: SettlementOptions): SettlementLoop {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const intervalMs = options.intervalMs ?? DEFAULT_SETTLE_INTERVAL_MS;
  const threshold = options.threshold ?? 0n;

  const pulseMs = options.pulseMs ?? 5_000;

  let cachedMaxBatch: number | undefined;
  let backoffMs = 0;
  /** Set by a failure's backoff. Nothing is sent before this. */
  let nextAttemptAt = 0;
  /** The periodic trigger: a settlement happens at least this often. */
  let nextIntervalAt = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  async function maxBatch(): Promise<number> {
    cachedMaxBatch ??= await options.sender.maxBatch();
    return cachedMaxBatch;
  }

  async function runOnce(): Promise<SettlementBatch | null> {
    if (running) return null;
    running = true;
    // Visible to the catch below, which needs the batch to reconcile it and cannot reach a
    // variable scoped to the try.
    let sent: SettlementBatch | undefined;
    try {
      try {
        // Inside the catch below, not outside it. `maxBatch` is a live contract read on the first
        // settlement of a process, so a public RPC having a bad minute threw straight through
        // `runOnce` and out of `tick`, which took the process down with it and killed the loop.
        const limit = await maxBatch();
        const batch = selectBatch({
          gate: options.gate,
          apiId: options.apiId,
          graceSeconds: options.graceSeconds,
          nowSeconds: BigInt(now()),
          maxBatch: limit,
        });
        if (batch === null) return null;
        sent = batch;

        const hash = await options.sender.send(batch);
        for (const [index, sessionId] of batch.sessionIds.entries()) {
          const cumulative = batch.cumulative[index];
          /* v8 ignore next -- the two arrays are built together and are the same length. */
          if (cumulative === undefined) continue;
          options.gate.ledger.markSettled(sessionId, cumulative);
        }
        backoffMs = 0;
        options.onSettled?.(batch, hash);
        // Confirm against the chain: the source re-decrypts `spent` once it sees the event, and
        // reconcile then agrees with what the contract actually took.
        await confirm(batch);
        return batch;
      } catch (error) {
        backoffMs = backoffMs === 0 ? BACKOFF_START_MS : Math.min(backoffMs * 2, BACKOFF_CAP_MS);
        const wait = retryAfterMs(error) ?? backoffMs;
        nextAttemptAt = Date.now() + wait;
        options.onError?.(error);
        // The same cumulative totals go out again next time. If the first attempt landed after
        // all, reconcile moves `reported` up to the chain's `spent` and the resend charges zero.
        // `sent` is undefined when the failure came before a batch was built, and there is then
        // nothing to reconcile.
        if (sent !== undefined) await reconcile(sent);
        return null;
      }
    } finally {
      running = false;
    }
  }

  async function confirm(batch: SettlementBatch): Promise<void> {
    try {
      await options.gate.refresh();
      reconcileFromCache(batch);
    } catch (error) {
      options.onError?.(error);
    }
  }

  async function reconcile(batch: SettlementBatch): Promise<void> {
    try {
      await options.gate.refresh();
      reconcileFromCache(batch);
    } catch {
      // A refresh that fails leaves `reported` where it was, which is the safe side: the next
      // attempt re-sends the same cumulative totals and the contract treats a repeat as a no-op.
    }
  }

  function reconcileFromCache(batch: SettlementBatch): void {
    for (const sessionId of batch.sessionIds) {
      const session = options.gate.session(sessionId);
      if (session?.spent === undefined) continue;
      options.gate.ledger.reconcile(sessionId, session.spent);
    }
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => void tick(), delayMs);
    timer.unref?.();
  }

  /**
   * One look at the books.
   *
   * The loop runs on a short pulse and settles when the interval is up, or sooner when something
   * forces it: a session close to the end of its settlement window, a revoke, or unsettled usage
   * past the threshold. A backoff from a failure holds everything back until it expires, because
   * retrying into a rate-limited relayer only makes the next attempt later.
   */
  async function tick(): Promise<void> {
    if (stopped) return;

    if (Date.now() >= nextAttemptAt) {
      const due = Date.now() >= nextIntervalAt;
      const forced =
        due ||
        shouldSettleNow({
          gate: options.gate,
          graceSeconds: options.graceSeconds,
          nowSeconds: BigInt(now()),
          threshold,
        });
      if (forced) {
        nextIntervalAt = Date.now() + intervalMs;
        try {
          await runOnce();
        } catch (error) {
          // `runOnce` handles its own failures, so reaching here means something unforeseen. The
          // loop still has to come back: a settlement window that closes while the process is up
          // but the loop is dead is revenue nobody can recover.
          options.onError?.(error);
        }
      }
    }

    schedule(pulseMs);
  }

  return {
    runOnce,
    start() {
      stopped = false;
      nextIntervalAt = Date.now() + intervalMs;
      schedule(pulseMs);
    },
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

/**
 * The relayer's own retry hint, in milliseconds.
 *
 * `RelayerRequestFailedError` carries `retryAfterSeconds`. Waiting what the relayer asks for beats
 * a backoff of our own, which would either hammer it or sit idle through the grace window.
 */
export function retryAfterMs(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const seconds = (error as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1_000);
  return null;
}
