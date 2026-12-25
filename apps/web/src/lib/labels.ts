import type { Address } from "viem";

/**
 * App labels, kept in this browser only.
 *
 * The vault has no label field, and adding one would put a buyer's own words for who they pay on
 * a public chain for nothing in return. So the label lives in local storage: it is a note to self,
 * it never leaves the device, and a buyer on another browser sees the session without it rather
 * than seeing a wrong one.
 */
const KEY = "nullfetch.labels.v2";

/** Each vault numbers its sessions from 1, so a number means nothing without the vault. */
function keyFor(vault: Address): string {
  return `${KEY}.${vault.toLowerCase()}`;
}

export type Labels = Record<string, string>;

export function readLabels(vault: Address, storage: Pick<Storage, "getItem"> = localStorage): Labels {
  try {
    const raw = storage.getItem(keyFor(vault));
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const labels: Labels = {};
    for (const [id, label] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof label === "string") labels[id] = label.slice(0, 64);
    }
    return labels;
  } catch {
    // A corrupt or unavailable store is not worth an error on a money screen; the rows just
    // show their session id instead.
    return {};
  }
}

export function writeLabel(
  vault: Address,
  sessionId: bigint,
  label: string,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): Labels {
  const labels = readLabels(vault, storage);
  const trimmed = label.trim().slice(0, 64);
  if (trimmed.length === 0) {
    delete labels[sessionId.toString(10)];
  } else {
    labels[sessionId.toString(10)] = trimmed;
  }
  try {
    storage.setItem(keyFor(vault), JSON.stringify(labels));
  } catch {
    // Private browsing and a full quota both land here. The label is lost, nothing else is.
  }
  return labels;
}
