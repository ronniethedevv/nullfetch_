import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { NonceEntry } from "./nonces.ts";

/** Bumped when the shape changes, so an old file is ignored rather than misread. */
export const STATE_VERSION = 1;

export interface PersistedState {
  version: number;
  apiId: string;
  /** Session id to the cumulative total the last successful settlement carried. */
  reported: Record<string, string>;
  /** Session id to what has been served since. */
  unsettled: Record<string, string>;
  nonces: NonceEntry[];
}

export const EMPTY_STATE: Omit<PersistedState, "apiId"> = {
  version: STATE_VERSION,
  reported: {},
  unsettled: {},
  nonces: [],
};

/**
 * The gate's restart state.
 *
 * Holds no key, no address and no request body: session ids, amounts and nonce hashes only. A gate
 * restart is an expected event, and without this file the usage served since the last settlement
 * is lost, which is money the seller never charges for, and the nonce set is lost, which lets a
 * request captured in the last 60 seconds be served again.
 */
export async function loadState(path: string, apiId: bigint): Promise<PersistedState> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return { ...EMPTY_STATE, apiId: apiId.toString(10) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A truncated file from a kill during a write. Starting clean loses unsettled usage, which
    // costs the seller money, but it never charges a buyer for calls that were not served.
    return { ...EMPTY_STATE, apiId: apiId.toString(10) };
  }

  if (!isPersistedState(parsed)) return { ...EMPTY_STATE, apiId: apiId.toString(10) };
  if (parsed.version !== STATE_VERSION) return { ...EMPTY_STATE, apiId: apiId.toString(10) };
  // A file from another API would credit this gate with another seller's usage.
  if (parsed.apiId !== apiId.toString(10)) return { ...EMPTY_STATE, apiId: apiId.toString(10) };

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
