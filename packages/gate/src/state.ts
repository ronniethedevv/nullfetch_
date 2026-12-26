import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { NonceEntry } from "./nonces.ts";

/** Bumped when the shape changes, so an old file is ignored rather than misread. */
export const STATE_VERSION = 2;

export interface PersistedState {
  version: number;
  /** The vault and the listing that the session ids below belong to. Both count from 1 on every vault. */
  vault: string;
  apiId: string;
  /** Session id to the cumulative total the last successful settlement carried. */
  reported: Record<string, string>;
  /** Session id to what has been served since. */
  unsettled: Record<string, string>;
  nonces: NonceEntry[];
}

export const EMPTY_STATE: Omit<PersistedState, "vault" | "apiId"> = {
  version: STATE_VERSION,
  reported: {},
  unsettled: {},
  nonces: [],
};

/**
 * What the last gate at this path left behind.
 *
 * It holds no key, no buyer's address and no request body: the vault, the listing, session ids, amounts and nonces
 * only. A gate restart is an expected event, and without this file the usage served since the last settlement is lost,
 * which is money the seller never charges for.
 */
export async function loadState(path: string, vault: string, apiId: bigint): Promise<PersistedState> {
  const empty = { ...EMPTY_STATE, vault, apiId: apiId.toString(10) };
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return empty;
  }

  // The state, and under it a line for each call charged since it was saved. No other line in it is a lone brace.
  const end = raw.indexOf("\n}\n");
  const state = end === -1 ? raw : raw.slice(0, end + 2);
  const charges = end === -1 ? "" : raw.slice(end + 3);

  let parsed: unknown;
  try {
    parsed = JSON.parse(state);
  } catch {
    // A truncated file from a kill during a write. Starting clean loses unsettled usage, which
    // costs the seller money, but it never charges a buyer for calls that were not served.
    return empty;
  }

  if (!isPersistedState(parsed)) return empty;
  if (parsed.version !== STATE_VERSION) return empty;
  // A file from another listing, or from the same number on another vault, would charge this gate's buyers
  // for calls that someone else made.
  if (parsed.apiId !== empty.apiId || parsed.vault.toLowerCase() !== vault.toLowerCase()) return empty;

  return withCharges(parsed, charges);
}

/** A state brought up to the last line for each session. A line that was cut short has no end, and is left out. */
function withCharges(state: PersistedState, lines: string): PersistedState {
  const unsettled = { ...state.unsettled };
  for (const [, sessionId = "", total = ""] of lines.matchAll(/^(\d+) (\d+)\n/gm)) {
    const reported = BigInt(state.reported[sessionId] ?? "0");
    unsettled[sessionId] = (BigInt(total) > reported ? BigInt(total) - reported : 0n).toString(10);
  }
  return { ...state, unsettled };
}

/** What a gate writes its state file with. */
export interface StateFile {
  /** Writes all of it again, with the state as it is when the turn comes. */
  save(state: () => PersistedState): Promise<void>;
  /** Adds a line with what a session has been charged in all. */
  charged(sessionId: bigint, total: bigint): Promise<void>;
}

/**
 * The one writer of a state file, which does one thing at a time.
 *
 * Saving all of it takes longer the more there is, so it happens every few seconds, and a call that is charged in
 * between adds a line. The line has the session's total and not the call's price. So one that the state above it
 * already includes does no harm, and nobody is charged twice because a gate was stopped at a bad moment.
 *
 * In turn, because two saves at once would share a temporary file, and a line added during one would go into the file
 * that it is about to replace.
 */
export function openStateFile(path: string): StateFile {
  let last: Promise<void> = Promise.resolve();
  function inTurn(write: () => Promise<void>): Promise<void> {
    const turn = last.then(write);
    // One that fails is for whoever asked for it. The next goes ahead.
    last = turn.catch(() => {});
    return turn;
  }
  return {
    save: (state) => inTurn(() => saveState(path, state())),
    charged: (sessionId, total) => inTurn(() => appendFile(path, `${sessionId} ${total}\n`, "utf8")),
  };
}

/** Writes through a temporary file and renames, so a kill mid-write cannot truncate the real one. */
export async function saveState(path: string, state: PersistedState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

function isPersistedState(value: unknown): value is PersistedState {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.version === "number" &&
    typeof candidate.vault === "string" &&
    typeof candidate.apiId === "string" &&
    isStringRecord(candidate.reported) &&
    isStringRecord(candidate.unsettled) &&
    Array.isArray(candidate.nonces) &&
    candidate.nonces.every(isNonceEntry)
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).every((entry) => typeof entry === "string" && /^[0-9]+$/.test(entry));
}

function isNonceEntry(value: unknown): value is NonceEntry {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.key === "string" && typeof candidate.expiresAt === "number";
}
