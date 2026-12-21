import type { Address } from "viem";

/**
 * One session as the gate knows it.
 *
 * `setAside` and `spent` are plaintext here because the settler decrypted them: the settler is
 * allowed on both handles by the "who can decrypt" table. They never leave the gate's memory.
 */
export interface SessionRecord {
  sessionId: bigint;
  buyer: Address;
  apiId: bigint;
  sessionKey: Address;
  pricePerCall: bigint;
  expiresAt: bigint;
  /** Unix seconds of the revoke, or 0n when the session has not been revoked. */
  revokedAt: bigint;
  closed: boolean;
  /** min(cap, balance) at open, decrypted by the settler. Undefined until the first decryption. */
  setAside?: bigint;
  /** What the chain has recorded as charged, decrypted by the settler. */
  spent?: bigint;
}

/** Why a session may not serve a request, or null when it may. */
export type SessionBlock = "unknown_session" | "session_revoked" | "session_expired";

/**
 * `end` as the contract computes it: the earlier of expiry and a revoke.
 *
 * The gate needs the same value, because the settlement window is `end + GRACE` and a settler that
 * disagreed with the contract about `end` would either settle too late or give up too early.
 */
export function sessionEnd(session: SessionRecord): bigint {
  if (session.revokedAt !== 0n && session.revokedAt < session.expiresAt) return session.revokedAt;
  return session.expiresAt;
}

/**
 * Whether a session may serve a request now.
 *
 * Serving stops at a revoke and at expiry. GRACE extends settlement, never service: a seller that
 * served inside the grace window would be charging for calls the buyer had already cut off.
 */
export function blockReason(session: SessionRecord | undefined, nowSeconds: bigint): SessionBlock | null {
  if (session === undefined) return "unknown_session";
  // A closed session is past its grace window, so "expired" is the honest answer and it tells a
  // caller nothing it could not read off the chain.
  if (session.closed) return "session_expired";
  if (session.revokedAt !== 0n) return "session_revoked";
  if (nowSeconds >= session.expiresAt) return "session_expired";
  return null;
}

/** Whether the chain will still accept a settlement for this session. */
export function isSettleable(session: SessionRecord, nowSeconds: bigint, graceSeconds: bigint): boolean {
  if (session.closed) return false;
  return nowSeconds <= sessionEnd(session) + graceSeconds;
}
