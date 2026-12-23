/**
 * The mixnet client's stored identity, in a browser.
 *
 * Left alone, Nym's client keeps its keys and its entry gateway in IndexedDB under one fixed name and picks both up
 * again on the next visit. Then a browser that once drew a slow gateway keeps it for good, two tabs share one identity,
 * and a page that says it stores nothing is wrong. So every connection gets a name of its own, and what earlier ones
 * left behind is deleted once it is a day old, by when no tab is expected to be using it.
 */
const PREFIX = "nullfetch-";
/** How `@nymproject/mix-tunnel` 0.3.7 names the database it makes for a client. */
const DATABASE = "wasm-client-storage-";
/** The library's own fixed name, which this page used before it had any of its own. */
const FIXED = "smolmix-wasm";
const KEEP_MS = 24 * 60 * 60 * 1000;

export function newClientId(now = Date.now()): string {
  return `${PREFIX}${now.toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Deletes what earlier connections left. Best effort: a browser that cannot list its databases keeps them. */
export async function dropOldIdentities(storage: IDBFactory | undefined, now = Date.now()): Promise<void> {
  if (typeof storage?.databases !== "function") return;
  try {
    for (const { name } of await storage.databases()) {
      if (name === undefined || !name.startsWith(DATABASE)) continue;
      const id = name.slice(DATABASE.length);
      const made = id.startsWith(PREFIX) ? Number.parseInt(id.slice(PREFIX.length), 36) : Number.NaN;
      if (id === FIXED || (Number.isFinite(made) && now - made > KEEP_MS)) storage.deleteDatabase(name);
    }
  } catch {
    // Private windows can refuse. Nothing here is worth failing a connection for.
  }
}
