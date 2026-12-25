import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
 * The gate's restart state.
 *
 * Holds no key, no buyer's address and no request body: the vault, the listing, session ids, amounts and nonce
 * hashes only. A gate
 * restart is an expected event, and without this file the usage served since the last settlement
 * is lost, which is money the seller never charges for, and the nonce set is lost, which lets a
 * request captured in the last 60 seconds be served again.
 */
export async function loadState(path: string, vault: string, apiId: bigint): Promise<PersistedState> {
  const empty = { ...EMPTY_STATE, vault, apiId: apiId.toString(10) };
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return empty;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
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

  return parsed;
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
