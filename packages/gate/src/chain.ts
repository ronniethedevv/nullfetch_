import type { Address, Hex, PublicClient } from "viem";
import { GateStartupError } from "./errors.ts";
import type { SessionSource } from "./gate.ts";
import type { SessionRecord } from "./sessions.ts";
import { VAULT_ABI } from "./vault-abi.ts";

/** An uninitialized `euint64` handle. The value behind it is zero and no relayer call is needed. */
const ZERO_HANDLE = `0x${"0".repeat(64)}` as Hex;

/** Turns handles into plaintext. The Zama SDK implements this; tests pass a fake. */
export interface Decryptor {
  /**
   * Decrypts handles the settler is allowed on.
   *
   * Returns a map from handle to value. A handle the settler cannot read is left out rather than
   * guessed at, so a missing entry means "not readable", never "zero".
   */
  decrypt(handles: readonly Hex[]): Promise<Map<Hex, bigint>>;
}

export interface ChainSessionSourceOptions {
  client: PublicClient;
  vault: Address;
  apiId: bigint;
  /** The block the vault was deployed in. Reading from 0 would scan the whole chain. */
  deploymentBlock: bigint;
  decryptor: Decryptor;
  /** Blocks per `getLogs` window. Public RPC endpoints cap the range they will scan. */
  logWindow?: bigint;
}

/** What the chain says about a session, before any decryption. */
interface RawSession {
  record: SessionRecord;
  /** `spent` has to be read again: the session is new, or a settlement has landed since. */
  spentDirty: boolean;
}

const EVENTS = {
  opened: abiEvent("SessionOpened"),
  revoked: abiEvent("SessionRevoked"),
  closed: abiEvent("SessionClosed"),
  settled: abiEvent("Settled"),
} as const;

/**
 * A session source backed by the chain.
 *
 * Events are the feed and `getSession` is the authority: a log tells the gate which sessions to
 * care about, and the contract's own view says what state each is in. Reading the view for a
 * session the gate already holds would cost one call per session per poll for state that only
 * changes when an event fires, so it is read once, when the session first appears, and again only
 * for the fields an event says have moved.
 */
export async function createChainSessionSource(options: ChainSessionSourceOptions): Promise<SessionSource> {
  const { client, vault, apiId, decryptor } = options;
  const logWindow = options.logWindow ?? 2_000n;
  if (logWindow <= 0n) throw new GateStartupError("logWindow must be positive.");

  const known = new Map<string, RawSession>();
  const timestamps = new Map<string, bigint>();
  let cursor = options.deploymentBlock;

  return {
    async snapshot(): Promise<SessionRecord[]> {
      const head = await client.getBlockNumber();
      if (head >= cursor) {
        await readLogs(cursor, head);
        cursor = head + 1n;
      }
      await fillInPlaintext();
      return [...known.values()].map((entry) => entry.record);
    },
  };

  async function readLogs(fromBlock: bigint, toBlock: bigint): Promise<void> {
    for (let start = fromBlock; start <= toBlock; start += logWindow) {
      const end = start + logWindow - 1n > toBlock ? toBlock : start + logWindow - 1n;
      await readWindow(start, end);
    }
  }

  async function readWindow(fromBlock: bigint, toBlock: bigint): Promise<void> {
    const [opened, revoked, closed, settled] = await Promise.all([
      client.getLogs({ address: vault, event: EVENTS.opened, args: { apiId }, fromBlock, toBlock }),
      client.getLogs({ address: vault, event: EVENTS.revoked, fromBlock, toBlock }),
      client.getLogs({ address: vault, event: EVENTS.closed, fromBlock, toBlock }),
      client.getLogs({ address: vault, event: EVENTS.settled, args: { apiId }, fromBlock, toBlock }),
    ]);

    for (const log of opened) {
      const { sessionId, buyer, sessionKey, pricePerCall, expiresAt } = log.args;
      if (
        sessionId === undefined ||
        buyer === undefined ||
        sessionKey === undefined ||
        pricePerCall === undefined ||
        expiresAt === undefined
      ) {
        continue;
      }
      known.set(sessionId.toString(10), {
        spentDirty: true,
        record: {
          sessionId,
          buyer,
          apiId,
          sessionKey,
          pricePerCall,
          expiresAt,
          revokedAt: 0n,
          closed: false,
        },
      });
    }

    // Revoke and close index only the session id, so these arrive for every API. Anything this
    // gate does not hold belongs to another seller.
    for (const log of revoked) {
      const entry = log.args.sessionId === undefined ? undefined : known.get(log.args.sessionId.toString(10));
      if (entry === undefined) continue;
      // The block's timestamp is what the contract wrote, so `end` here matches the contract's.
      entry.record.revokedAt = await blockTimestamp(log.blockNumber);
    }

    for (const log of closed) {
      const entry = log.args.sessionId === undefined ? undefined : known.get(log.args.sessionId.toString(10));
      if (entry === undefined) continue;
      entry.record.closed = true;
    }

    // A settlement moved `spent`, and the handle is new, so the old plaintext is stale.
    for (const log of settled) {
      for (const sessionId of log.args.sessionIds ?? []) {
        const entry = known.get(sessionId.toString(10));
        if (entry !== undefined) entry.spentDirty = true;
      }
    }
  }

  async function blockTimestamp(blockNumber: bigint | null): Promise<bigint> {
    if (blockNumber === null) return 0n;
    const key = blockNumber.toString(10);
    const cached = timestamps.get(key);
    if (cached !== undefined) return cached;
    const block = await client.getBlock({ blockNumber });
    timestamps.set(key, block.timestamp);
    return block.timestamp;
  }

  /**
   * Reads the handles and decrypts them.
   *
   * `setAside` is fixed for the life of a session, so it is decrypted once. `spent` is decrypted
   * when the session first appears and after every settlement that named it.
   */
  async function fillInPlaintext(): Promise<void> {
    const needed = [...known.values()].filter((entry) => entry.record.setAside === undefined || entry.spentDirty);
    if (needed.length === 0) return;

    const handles = new Map<string, { setAside: Hex; spent: Hex }>();
    for (const entry of needed) {
      const session = await client.readContract({
        address: vault,
        abi: VAULT_ABI,
        functionName: "getSession",
        args: [entry.record.sessionId],
      });
      // The view is the authority on these, and a log the gate missed would otherwise leave them
      // wrong until the next restart.
      entry.record.closed = session.closed;
      entry.record.revokedAt = session.revokedAt;
      entry.record.expiresAt = session.expiresAt;
      entry.record.pricePerCall = session.pricePerCall;
      handles.set(entry.record.sessionId.toString(10), {
        setAside: session.setAside,
        spent: session.spent,
      });
    }

    // Only the fields that still need a value. `setAside` is fixed for the life of a session, so
    // asking for it again after every settlement would spend a rate-limited relayer round trip on
    // a number that cannot have moved.
    const toDecrypt = new Set<Hex>();
    for (const entry of needed) {
      const pair = handles.get(entry.record.sessionId.toString(10));
      /* v8 ignore next -- every needed entry got a handle pair above. */
      if (pair === undefined) continue;
      if (entry.record.setAside === undefined && pair.setAside !== ZERO_HANDLE) toDecrypt.add(pair.setAside);
      if (entry.spentDirty && pair.spent !== ZERO_HANDLE) toDecrypt.add(pair.spent);
    }

    const values = toDecrypt.size === 0 ? new Map<Hex, bigint>() : await decryptor.decrypt([...toDecrypt]);

    for (const entry of needed) {
      const pair = handles.get(entry.record.sessionId.toString(10));
      /* v8 ignore next -- every needed entry got a handle pair above. */
      if (pair === undefined) continue;

      // A handle that would not decrypt stays undefined. The gate then treats the session as
      // having nothing available, which refuses calls rather than serving them unpaid.
      if (entry.record.setAside === undefined) {
        const setAside = pair.setAside === ZERO_HANDLE ? 0n : values.get(pair.setAside);
        if (setAside !== undefined) entry.record.setAside = setAside;
      }
      if (entry.spentDirty) {
        const spent = pair.spent === ZERO_HANDLE ? 0n : values.get(pair.spent);
        if (spent !== undefined) {
          entry.record.spent = spent;
          entry.spentDirty = false;
        }
      }
    }
  }
}

/** One event of the generated ABI, with its argument types intact. */
type VaultEvent<TName extends string> = Extract<(typeof VAULT_ABI)[number], { type: "event"; name: TName }>;

function abiEvent<TName extends string>(name: TName): VaultEvent<TName> {
  const found = VAULT_ABI.find(
    (entry): entry is VaultEvent<TName> => entry.type === "event" && "name" in entry && entry.name === name,
  );
  /* v8 ignore next -- the ABI is generated from the build, so every name here exists. */
  if (found === undefined) throw new GateStartupError(`The vault ABI has no ${name} event.`);
  return found;
}
