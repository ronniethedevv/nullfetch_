import type { Address, Hex, PublicClient } from "viem";
import { GateStartupError } from "./errors.ts";
import type { SessionSource } from "./gate.ts";
import { blockReason, isReadable } from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";
import { VAULT_ABI } from "./vault-abi.ts";
import { retryAfterMs, stillPending } from "./wait.ts";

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
  decryptor: Decryptor;
  /** Blocks per `getLogs` window. Public RPC endpoints cap the range they will scan. */
  logWindow?: bigint;
  /** Milliseconds between reads of the chain while the relayer has not answered. */
  readAgainMs?: number;
  /** Called when a session's amounts could not be decrypted, once until they can be. They are asked for again. */
  onUnread?: (sessionId: bigint, error: unknown) => void;
}

/** A session on the chain, and how reading its amounts is going. */
interface KnownSession {
  record: SessionRecord;
  /** `spent` has to be read again: the session is new, or a settlement has landed since. */
  spentDirty: boolean;
  /** How many settlements have named it, to tell when one lands while its `spent` is being decrypted. */
  settlements: number;
  reading: boolean;
  /** How many times in a row reading them has failed. */
  failures: number;
  /** Not before this, in milliseconds. */
  tryAgainAt: number;
}

/** Sessions read from the contract at once. */
const SESSIONS_AT_ONCE = 25n;

/** Sessions whose amounts are asked for at once, each in a request of its own. */
const AMOUNTS_AT_ONCE = 5;

/** How many times the chain is read again while the relayer has not answered, before going on without it. */
const READS_WHILE_WAITING = 3;

/** The longest pause before a session's amounts are asked for again. */
const LONGEST_PAUSE_MS = 60_000;

/**
 * How many blocks before the first head to read events from. A public endpoint is many nodes, and the one that
 * described the sessions may be a few blocks behind the one that gave the head.
 */
const START_OVERLAP = 50n;

const EVENTS = {
  revoked: abiEvent("SessionRevoked"),
  closed: abiEvent("SessionClosed"),
  settled: abiEvent("Settled"),
} as const;

/**
 * A session source backed by the chain.
 *
 * The contract numbers its sessions, so new ones are found by its count and read from its own view. Events
 * say only what has changed since: reading the view of every session on every poll would cost a call each for
 * state that moves when an event fires.
 *
 * Nothing here reads old events. Providers throw them away after a while, and a gate that needed them would
 * stop being able to start, and would take longer to start every day until then.
 */
export async function createChainSessionSource(options: ChainSessionSourceOptions): Promise<SessionSource> {
  const { client, vault, apiId, decryptor } = options;
  const logWindow = options.logWindow ?? 2_000n;
  const readAgainMs = options.readAgainMs ?? 3_000;
  if (logWindow <= 0n) throw new GateStartupError("logWindow must be positive.");
  // It is also what the pause after a failure is measured in, and with no pause one that fails is asked about for ever.
  if (!(readAgainMs > 0)) throw new GateStartupError("readAgainMs must be positive.");

  const known = new Map<string, KnownSession>();
  const timestamps = new Map<string, bigint>();
  /** The next block to read events from. Unset until the sessions have been read once. */
  let cursor: bigint | undefined;
  /** When the last block whose events have been read was made. */
  let lastBlockTime = 0n;
  /** The highest session id read so far. */
  let lastSession = 0n;
  /** How many requests to the relayer are out. */
  let asking = 0;

  return {
    lastBlockTime: () => Number(lastBlockTime),
    async snapshot(): Promise<SessionRecord[]> {
      await readChain();
      const amounts = readAmounts();
      // Worth a short wait, because the relayer usually answers in a few seconds and a session cannot be used until
      // it has. It can also take a minute to give up, and neither a revoke nor another session must wait for that:
      // the chain is read again meanwhile, and an answer that comes later goes into the record it is for.
      for (let reads = 0; reads < READS_WHILE_WAITING && (await stillPending(amounts, readAgainMs)); reads += 1) {
        // A read that fails here is left to the next one.
        await readChain().catch(() => {});
        void readAmounts();
      }
      return [...known.values()].map((entry) => entry.record);
    },
  };

  async function readChain(): Promise<void> {
    // The head first: anything that happens after it is in a block the next read covers.
    const head = await client.getBlock();
    await findNewSessions();
    cursor ??= head.number > START_OVERLAP ? head.number - START_OVERLAP : 0n;
    if (head.number >= cursor) await readLogs(cursor, head.number);
    // Checked again, because the settlement loop reads the chain too. Of two reads under way at once, the one
    // that began first can be the last to finish.
    if (head.number < cursor) return;
    cursor = head.number + 1n;
    lastBlockTime = head.timestamp;
  }

  async function findNewSessions(): Promise<void> {
    const count = await client.readContract({ address: vault, abi: VAULT_ABI, functionName: "sessionCount" });
    while (lastSession < count) {
      const last = lastSession + SESSIONS_AT_ONCE < count ? lastSession + SESSIONS_AT_ONCE : count;
      const ids = Array.from({ length: Number(last - lastSession) }, (_, index) => lastSession + 1n + BigInt(index));
      const found = await Promise.all(ids.map(async (sessionId) => ({ sessionId, ...(await readSession(sessionId)) })));
      for (const session of found) {
        // The count is for the whole vault, so most of these may belong to other sellers. One that is here
        // already came from another read under way at the same time.
        if (session.apiId !== apiId || known.has(session.sessionId.toString(10))) continue;
        const { sessionId, buyer, sessionKey, pricePerCall, expiresAt, revokedAt, closed } = session;
        known.set(sessionId.toString(10), {
          spentDirty: true,
          settlements: 0,
          reading: false,
          failures: 0,
          tryAgainAt: 0,
          record: { sessionId, buyer, apiId, sessionKey, pricePerCall, expiresAt, revokedAt, closed },
        });
      }
      if (last > lastSession) lastSession = last;
    }
  }

  function readSession(sessionId: bigint) {
    return client.readContract({ address: vault, abi: VAULT_ABI, functionName: "getSession", args: [sessionId] });
  }

  async function readLogs(fromBlock: bigint, toBlock: bigint): Promise<void> {
    for (let start = fromBlock; start <= toBlock; start += logWindow) {
      const end = start + logWindow - 1n > toBlock ? toBlock : start + logWindow - 1n;
      await readWindow(start, end);
    }
  }

  async function readWindow(fromBlock: bigint, toBlock: bigint): Promise<void> {
    const [revoked, closed, settled] = await Promise.all([
      client.getLogs({ address: vault, event: EVENTS.revoked, fromBlock, toBlock }),
      client.getLogs({ address: vault, event: EVENTS.closed, fromBlock, toBlock }),
      client.getLogs({ address: vault, event: EVENTS.settled, args: { apiId }, fromBlock, toBlock }),
    ]);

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
        if (entry === undefined) continue;
        entry.spentDirty = true;
        entry.settlements += 1;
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
   * Asks for the amounts that are missing, and resolves once everything it asked for has been answered or has failed.
   *
   * One request for each session. A request for several fails as a whole when one of them is not ready, and one that
   * has just been opened may not be: Zama's network has still to compute what is in it, which can take minutes.
   */
  async function readAmounts(): Promise<void> {
    const started: Promise<void>[] = [];
    while (asking < AMOUNTS_AT_ONCE) {
      const entry = nextToRead();
      if (entry === undefined) break;
      started.push(readOneAfterAnother(entry));
    }
    await Promise.all(started);
  }

  async function readOneAfterAnother(first: KnownSession): Promise<void> {
    asking += 1;
    try {
      for (let entry: KnownSession | undefined = first; entry !== undefined; entry = nextToRead()) await readOne(entry);
    } finally {
      asking -= 1;
    }
  }

  /**
   * Which session to ask about next: one that has not failed before one that has, and then one that cannot be used
   * until its amounts are in before one whose spending is only being brought up to date.
   */
  function nextToRead(): KnownSession | undefined {
    const now = Date.now();
    return [...known.values()]
      .filter((entry) => !entry.reading && entry.tryAgainAt <= now && isMissingAmounts(entry))
      .sort((a, b) => a.failures - b.failures || Number(isReadable(a.record)) - Number(isReadable(b.record)))[0];
  }

  /** A session that has ended needs none: it takes no more calls, and settling one goes by what the gate metered. */
  function isMissingAmounts(entry: KnownSession): boolean {
    return (entry.spentDirty || !isReadable(entry.record)) && blockReason(entry.record, lastBlockTime) === null;
  }

  async function readOne(entry: KnownSession): Promise<void> {
    entry.reading = true;
    try {
      await decryptInto(entry);
      entry.failures = 0;
    } catch (error) {
      entry.failures += 1;
      const pause = Math.min(readAgainMs * 2 ** entry.failures, LONGEST_PAUSE_MS);
      entry.tryAgainAt = Date.now() + (retryAfterMs(error) ?? pause);
      if (entry.failures === 1) options.onUnread?.(entry.record.sessionId, error);
    } finally {
      entry.reading = false;
    }
  }

  /**
   * Reads a session's handles and decrypts those that are needed.
   *
   * `setAside` and `dailyLimit` are fixed for the life of a session, so they are decrypted once: asking for them
   * again after every settlement would spend the relayer's time on numbers that cannot have moved. `spent` is
   * decrypted when the session first appears and after every settlement that named it, and `dayCeiling` with the
   * first settlement of each day.
   *
   * `spent`, `dayCeiling` and `day` are taken over together or not at all. A new `spent` beside an old `day` would
   * read as a day not yet settled on, and hand out the whole limit again on top of what the day has already used.
   */
  async function decryptInto(entry: KnownSession): Promise<void> {
    const { record, settlements } = entry;
    const session = await readSession(record.sessionId);
    // The view is the authority on these, and a log the gate missed would otherwise leave them
    // wrong until the next restart. The first two are never undone on chain, so they are not undone
    // here either: a public endpoint is many nodes, and this one may be behind the one that told of them.
    record.closed ||= session.closed;
    if (record.revokedAt === 0n) record.revokedAt = session.revokedAt;
    record.expiresAt = session.expiresAt;
    record.pricePerCall = session.pricePerCall;

    const needed = new Set<Hex>();
    if (record.setAside === undefined) needed.add(session.setAside);
    if (record.dailyLimit === undefined) needed.add(session.dailyLimit);
    if (entry.spentDirty) needed.add(session.spent);
    if (entry.spentDirty && record.day !== session.day) needed.add(session.dayCeiling);
    const encrypted = [...needed].filter((handle) => handle !== ZERO_HANDLE);
    const values = encrypted.length === 0 ? new Map<Hex, bigint>() : await decryptor.decrypt(encrypted);
    const valueOf = (handle: Hex): bigint | undefined => (handle === ZERO_HANDLE ? 0n : values.get(handle));

    // An amount that would not decrypt stays undefined, never zero. Zero would read as "nothing spent", and let the
    // gate serve calls that the chain will not charge for.
    if (record.setAside === undefined) {
      const setAside = valueOf(session.setAside);
      if (setAside !== undefined) record.setAside = setAside;
    }
    if (record.dailyLimit === undefined) {
      const dailyLimit = valueOf(session.dailyLimit);
      if (dailyLimit !== undefined) record.dailyLimit = dailyLimit;
    }
    if (entry.spentDirty) {
      const spent = valueOf(session.spent);
      const dayCeiling = record.day === session.day ? record.dayCeiling : valueOf(session.dayCeiling);
      if (spent !== undefined && dayCeiling !== undefined) {
        // Neither the day nor what has been spent ever goes back, so an answer that is behind in either is the
        // older one: a public endpoint is many nodes.
        if (spent >= (record.spent ?? 0n) && session.day >= (record.day ?? 0)) {
          Object.assign(record, { spent, dayCeiling, day: session.day });
        }
        if (entry.settlements === settlements) entry.spentDirty = false;
      }
    }
    // A failure like any other, so that it is asked for again after a pause and not at once, over and over.
    if ([...needed].some((handle) => valueOf(handle) === undefined)) throw new Error("The relayer left an amount out.");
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
