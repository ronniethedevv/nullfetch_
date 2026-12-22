import type { Hex } from "viem";

/** Seconds a nonce is remembered. Longer than the request window, so no nonce expires while valid. */
export const NONCE_TTL_SECONDS = 180;
/** How long after boot the gate distrusts timestamps from before it started. */
export const BOOT_GUARD_SECONDS = 65;

export interface NonceEntry {
  /** Scoped per session: two sessions may use the same 16 bytes without colliding. */
  key: string;
  expiresAt: number;
}

/**
 * The seen-nonce set.
 *
 * Kept per session and persisted next to the unsettled-usage file. Nonce memory held only in
 * process means a restart lets a request captured in the last 60 seconds be served and charged
 * again, and restarts are an expected event, because the unsettled file already assumes them.
 *
 * This is a single-instance store. Two gate processes behind one hostname do not share it, which
 * is why the origin is part of the signed message and why horizontal scaling needs Redis or
 * equivalent before it is safe.
 */
export class NonceSet {
  readonly #seen = new Map<string, number>();
  readonly #startedAt: number;
  readonly #ttl: number;

  public constructor(startedAtSeconds: number, ttlSeconds: number = NONCE_TTL_SECONDS) {
    this.#startedAt = startedAtSeconds;
    this.#ttl = ttlSeconds;
  }

  /** Unix seconds when this process started serving. */
  public get startedAt(): number {
    return this.#startedAt;
  }

  /**
   * Whether a timestamp predates this process and the boot guard is still up.
   *
   * For the first 65 seconds the gate cannot know whether a request from before it started was
   * already served by the process it replaced, so it refuses rather than risk serving it twice.
   * After that the request window has passed and nothing from before the restart can still be
   * fresh, so the guard lifts on its own.
   */
  public isInsideBootGuard(ts: number, nowSeconds: number): boolean {
    if (nowSeconds >= this.#startedAt + BOOT_GUARD_SECONDS) return false;
    // `<`, so a request stamped in the very second of the restart is served. That second is
    // genuinely ambiguous: with whole-second stamps the gate cannot tell a request signed just
    // before the restart from one signed just after, and it has to pick which way to be wrong.
    // `<=` would close a one-second replay window that opens only after a crash which left no
    // state file, at the price of refusing every legitimate request in the gate's first second of
    // life, on every restart. The narrow risk is written down in docs/threat-model.md instead.
    return ts < this.#startedAt;
  }

  /**
   * Records a nonce, or reports that it was already there.
   *
   * One call does both so a caller cannot check and then forget to record, which is the shape a
   * replay slips through.
   */
  public claim(sessionId: bigint, nonce: Hex, nowSeconds: number): boolean {
    this.#sweep(nowSeconds);
    const key = `${sessionId.toString(10)}:${nonce.toLowerCase()}`;
    if (this.#seen.has(key)) return false;
    this.#seen.set(key, nowSeconds + this.#ttl);
    return true;
  }

  public get size(): number {
    return this.#seen.size;
  }

  /** The live entries, for the state file. Expired ones are dropped first. */
  public entries(nowSeconds: number): NonceEntry[] {
    this.#sweep(nowSeconds);
    return [...this.#seen].map(([key, expiresAt]) => ({ key, expiresAt }));
  }

  /** Restores entries from the state file, dropping any that have already expired. */
  public restore(entries: readonly NonceEntry[], nowSeconds: number): void {
    for (const entry of entries) {
      if (entry.expiresAt > nowSeconds) this.#seen.set(entry.key, entry.expiresAt);
    }
  }

  #sweep(nowSeconds: number): void {
    for (const [key, expiresAt] of this.#seen) {
      if (expiresAt <= nowSeconds) this.#seen.delete(key);
    }
  }
}
