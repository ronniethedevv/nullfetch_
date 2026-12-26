import { isLoopbackHost } from "@nullfetch/client";
import type { Address, Hex } from "viem";
import type { Amount } from "./amounts.ts";
// The ABI is generated from the Foundry build by `npm run abi:gate` and checked in CI by
// `npm run abi:gate:check`. Importing the generated file rather than copying it keeps the app from
// drifting away from the deployed contract, which is the failure a hand-copied ABI always ends in.
import { VAULT_ABI } from "../../../../packages/gate/src/vault-abi.ts";
import { ceilingOn, dayOf } from "../../../../packages/gate/src/sessions.ts";

export { VAULT_ABI };

/** `getApi` returns this. Registration is permissionless, so none of it is trustworthy. */
export interface Api {
  owner: Address;
  settler: Address;
  pricePerCall: bigint;
  active: boolean;
  name: string;
  endpoint: string;
}

/** `getSession` returns this. The last four are handles, not numbers. */
export interface Session {
  buyer: Address;
  apiId: bigint;
  sessionKey: Address;
  pricePerCall: bigint;
  expiresAt: bigint;
  revokedAt: bigint;
  closed: boolean;
  /** The UTC day `dayCeiling` is for. */
  day: number;
  setAside: Hex;
  spent: Hex;
  dailyLimit: Hex;
  dayCeiling: Hex;
}

/**
 * What a buyer can do with a session right now.
 *
 * `live`            the app can still spend.
 * `settling`        revoked or expired, and the seller still has until `settlesAt` to report usage.
 * `closeable`       the window has passed; `closeSession` returns what is left to the balance.
 * `closed`          already returned.
 *
 * The settling state exists because `closeSession` before the grace would take back money the
 * seller has already earned but not yet settled. The UI shows the deadline rather than a disabled
 * button with no explanation.
 */
export type SessionStatus =
  | { kind: "live"; expiresAt: bigint }
  | { kind: "settling"; reason: "revoked" | "expired"; settlesAt: bigint }
  | { kind: "closeable" }
  | { kind: "closed" };

/**
 * `end` is the earlier of expiry and revocation, matching `sessionEnd` in the contract: a revoke
 * brings the deadline forward, it never pushes it back.
 */
export function sessionEnd(session: Pick<Session, "expiresAt" | "revokedAt">): bigint {
  if (session.revokedAt === 0n) return session.expiresAt;
  return session.revokedAt < session.expiresAt ? session.revokedAt : session.expiresAt;
}

export function sessionStatus(session: Session, nowSeconds: bigint, grace: bigint): SessionStatus {
  if (session.closed) return { kind: "closed" };

  const end = sessionEnd(session);
  // Revoked once the chain says so, even when the clock here is behind the block it says so in.
  if (session.revokedAt === 0n && nowSeconds < end) return { kind: "live", expiresAt: session.expiresAt };

  const settlesAt = end + grace;
  if (nowSeconds < settlesAt) {
    return { kind: "settling", reason: session.revokedAt === 0n ? "expired" : "revoked", settlesAt };
  }
  return { kind: "closeable" };
}

/** The label a row shows for its status. Plain words, because this is where a buyer's money is. */
export function statusLabel(status: SessionStatus, when: (at: bigint) => string): string {
  switch (status.kind) {
    case "live":
      return `Active, expires ${when(status.expiresAt)}`;
    case "settling":
      return `Settling, the seller has until ${when(status.settlesAt)}`;
    case "closeable":
      return "Ready to return to your balance";
    case "closed":
      return "Returned to your balance";
  }
}

/**
 * How much of a set-aside is spent, as a whole percentage from 0 to 100, for the bar on a row.
 *
 * `undefined` until both numbers are revealed. The length of that bar is the amount spent, so a
 * caller with nothing to go on has to draw nothing, not zero.
 */
export function spentPercent(setAside: Amount, spent: Amount): number | undefined {
  if (typeof setAside !== "bigint" || typeof spent !== "bigint") return undefined;
  if (setAside <= 0n) return 0;
  return spent >= setAside ? 100 : Number((spent * 100n) / setAside);
}

/**
 * What an app may use in a day, and how much of that is left today.
 *
 * `undefined` until all four numbers are revealed, and for a session with no daily limit, which on chain is one with
 * a limit as large as its set-aside. The rule is the gate's own, so the two cannot disagree. Usage the seller has not
 * settled yet is not in it, here as in every other figure on the page.
 */
export function dailyAllowance(
  session: Session,
  read: (handle: Hex) => Amount,
  nowSeconds: number,
): { limit: bigint; left: bigint } | undefined {
  const setAside = read(session.setAside);
  const spent = read(session.spent);
  const dailyLimit = read(session.dailyLimit);
  const dayCeiling = read(session.dayCeiling);
  if (typeof setAside !== "bigint" || typeof spent !== "bigint") return undefined;
  if (typeof dailyLimit !== "bigint" || typeof dayCeiling !== "bigint") return undefined;
  if (dailyLimit >= setAside) return undefined;
  const { buyer, apiId, sessionKey, pricePerCall, expiresAt, revokedAt, closed, day } = session;
  const known = { sessionId: 0n, buyer, apiId, sessionKey, pricePerCall, expiresAt, revokedAt, closed, day };
  const ceiling = ceilingOn({ ...known, setAside, spent, dailyLimit, dayCeiling }, dayOf(nowSeconds));
  return { limit: dailyLimit, left: ceiling > spent ? ceiling - spent : 0n };
}

/**
 * Whether an endpoint may be shown as a link.
 *
 * Anyone can register an API with any `name` and `endpoint`, so both are attacker-controlled
 * strings. React escapes them when they are rendered as text, which covers the name. A link is
 * different: `javascript:` and `data:` URLs run in the page, so only `https:` is ever linked.
 * Everything else is shown as plain text.
 */
export function isLinkableEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Whether a listing's address means "this machine", so that only a program on the seller's own can call it.
 * An endpoint that is no URL at all cannot be called from anywhere, and counts the same.
 */
export function isLocalEndpoint(endpoint: string): boolean {
  try {
    return isLoopbackHost(new URL(endpoint).hostname);
  } catch {
    return true;
  }
}

/** The order to offer listings in: the ones an app can reach, newest first, and then the rest. */
export function inOfferOrder<T extends { apiId: bigint; endpoint: string }>(apis: readonly T[]): T[] {
  return [...apis].sort((a, b) => {
    const local = Number(isLocalEndpoint(a.endpoint)) - Number(isLocalEndpoint(b.endpoint));
    return local !== 0 ? local : a.apiId < b.apiId ? 1 : -1;
  });
}

/** Seconds since the epoch for an expiry the buyer picked in days. */
export function expiryFromDays(days: number, nowSeconds: bigint): bigint {
  if (!Number.isInteger(days) || days <= 0) throw new RangeError("an expiry is a whole number of days");
  return nowSeconds + BigInt(days) * 86_400n;
}
