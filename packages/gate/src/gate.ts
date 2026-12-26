import { createHash } from "node:crypto";
import { CHARGED_HEADER } from "@nullfetch/client";
import type { NfRequestMessage } from "@nullfetch/client";
import type { Address } from "viem";
import { AllowanceLedger } from "./allowance.ts";
import type { Reservation, Usage } from "./allowance.ts";
import { GateRejection, GateStartupError } from "./errors.ts";
import { NonceSet } from "./nonces.ts";
import type { ReceiptBook } from "./receipts.ts";
import { parseRoutes } from "./routes.ts";
import type { Route } from "./routes.ts";
import { STATE_VERSION, loadState, openStateFile } from "./state.ts";
import type { PersistedState } from "./state.ts";
import { dayOf, isReadable } from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";
import { createUpstream } from "./upstream.ts";
import type { Caller, ForwardMode } from "./upstream.ts";
import { canonicalTargetOf, verifyRequest } from "./verify.ts";
import type { IncomingRequest, VerifiedRequest } from "./verify.ts";
import { stillPending } from "./wait.ts";

/**
 * Calls stop when the last block read is older than this.
 *
 * A gate learns of a revoke by reading the chain, and the contract cannot tell a call made before a revoke from
 * one made after it. A gate that went on without the chain would serve a revoked app and charge the buyer for it,
 * for as long as the outage lasted. The time is the block's own and not when it was asked for, because an
 * endpoint that has fallen behind goes on answering.
 */
export const MAX_CHAIN_AGE_SECONDS = 60;

/** How long a call waits for one more try at reading the chain before it is refused. */
const CATCH_UP_MS = 5_000;

/** How long an answer waits for its charge to be written down. */
const WRITE_DOWN_MS = 1_000;

/** Where sessions come from. The chain reader implements this; tests pass a fake. */
export interface SessionSource {
  /** Every session of this gate's API that the source knows about. */
  snapshot(): Promise<SessionRecord[]>;
  /** When the last block it has read was made, in Unix seconds. It has not seen a revoke later than that. */
  lastBlockTime(): number;
}

export interface GateOptions {
  chainId: number;
  vault: Address;
  apiId: bigint;
  /** The gate's own public origin, as the signed `origin` field must read. */
  publicOrigin: string;
  /** The API behind the gate. The signed path and query are added to it, unless `forward` says not to. */
  upstreamUrl: string;
  /** Defaults to `path`. `fixed` sends every request to `upstreamUrl` itself. */
  forward?: ForwardMode;
  /** Sent on every upstream request, over anything the caller sent: the seller's own API key. */
  upstreamHeaders?: Readonly<Record<string, string>>;
  /** What is for sale, such as `["GET /v1/*", "POST /v1/search x5"]`. Every route when absent. */
  routes?: readonly string[];
  /**
   * Charge for a 4xx too. Off unless the seller asks, so a buyer does not pay for a mistyped request.
   * For an API where "no such name" is what the caller came to find out.
   */
  chargeErrors?: boolean;
  /** Send the API the session id and the buyer's address, so it can tell its customers apart. */
  identifyBuyer?: boolean;
  /**
   * Turn links in JSON answers that point at the API's own address into the gate's, when they lead to
   * something on sale. On unless told otherwise. Links in headers are always turned.
   */
  rewriteLinks?: boolean;
  sessions: SessionSource;
  /** Told of every answer once all of it has been passed on, so that it can sign a receipt for it. */
  receipts?: ReceiptBook;
  /** Path to the state file, which has to be writable. A gate started again goes on from there. */
  statePath: string;
  /** Defaults to the global fetch. The seller's own traffic is direct; only agents route. */
  fetch?: typeof globalThis.fetch;
  /** Unix seconds. Injectable so tests do not depend on the clock. */
  now?: () => number;
}

export interface GateResult {
  response: Response;
  sessionId: bigint;
  /**
   * True when this call was metered. A 5xx, a 401, a transport failure or a redirect to a route that
   * costs as much never is, and another 4xx is only when the seller charges for those. If the API
   * breaks off partway through the body, the charge is given back when that happens, unless a
   * settlement has already carried it to the chain, where nothing takes it back.
   */
  charged: boolean;
}

/** What a buyer can know before paying. All of it is public. */
export interface GateTerms {
  origin: string;
  routes: readonly Route[];
  chargesErrors: boolean;
  identifiesBuyer: boolean;
}

export interface GateSnapshotEntry {
  sessionId: string;
  pricePerCall: string;
  remaining: string;
  callsLeft: string;
  reported: string;
  unsettled: string;
}

/** How far behind the chain a gate is. */
export interface ChainView {
  /** The age of the last block it has read. */
  secondsBehind: number;
  /** False once that is too old to tell whether a session has been revoked. */
  takingCalls: boolean;
}

/** A call that is for sale. */
export interface PricedCall {
  method: string;
  path: string;
  /** What it costs, as a multiple of the listing's price. */
  units: bigint;
}

/** The API's answer as the caller should see it, and whether it is one to pay for. */
export interface Answered {
  answer: Response;
  charged: boolean;
}

export interface Gate {
  /** Verifies, reserves, forwards and meters one request. Throws `GateRejection` on refusal. */
  handle(request: IncomingRequest): Promise<GateResult>;
  /** What this call costs, or undefined when it is not for sale. */
  price(request: Pick<IncomingRequest, "method" | "target">): PricedCall | undefined;
  /** Sends a call on to the API without metering it. For whoever has been paid for it some other way. */
  forward(request: IncomingRequest, call: PricedCall, caller: Caller): Promise<Answered>;
  /** Throws `GateRejection` when the chain cannot be read, after one more try. */
  assertChainInView(): Promise<void>;
  /** Reloads sessions from the source. The poll loop calls this; tests call it directly. */
  refresh(): Promise<void>;
  /** Writes the whole state file again. Charges go into it as they are made, so this is for the nonces and the rest. */
  persist(): Promise<void>;
  chain(): ChainView;
  session(sessionId: bigint): SessionRecord | undefined;
  /** Every session the gate serves, with what each has left. No handles, no keys. */
  snapshot(): GateSnapshotEntry[];
  readonly terms: GateTerms;
  readonly ledger: AllowanceLedger;
  readonly nonces: NonceSet;
}

/**
 * Builds a gate.
 *
 * A null or zero vault address is a startup failure rather than a default: a gate that silently
 * finds no sessions serves nothing and charges nothing, which looks like an outage with no cause.
 */
export async function createGate(options: GateOptions): Promise<Gate> {
  assertVault(options.vault);
  if (options.apiId === 0n) throw new GateStartupError("apiId 0 is not an API: ids start at 1.");
  assertOrigin(options.publicOrigin);

  const sold = parseRoutes(options.routes);
  const upstream = createUpstream({
    upstreamUrl: options.upstreamUrl,
    publicOrigin: options.publicOrigin,
    forward: options.forward ?? "path",
    headers: options.upstreamHeaders ?? {},
    identifyBuyer: options.identifyBuyer === true,
    ...(options.rewriteLinks === false ? {} : { linkedPath: sold.sells }),
  });
  const chargesErrors = options.chargeErrors === true;

  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const ledger = new AllowanceLedger();
  const nonces = new NonceSet(now());
  const cache = new Map<string, SessionRecord>();

  const file = openStateFile(options.statePath);
  const persist = () => file.save(() => buildState(options.vault, options.apiId, ledger, nonces, now()));

  const restored = await loadState(options.statePath, options.vault, options.apiId);
  restoreLedger(ledger, restored);
  nonces.restore(restored.nonces, now());
  // Before the first charge is added to it. The file may be another listing's, or end in the middle of a line.
  await persist();

  async function refresh(): Promise<void> {
    const sessions = await options.sessions.snapshot();
    const seen = new Set<string>();
    for (const session of sessions) {
      if (session.apiId !== options.apiId) continue;
      // A session with nothing set aside, or nothing to spend in a day, cannot pay for a call, so holding it
      // would only let empty sessions fill the cache.
      if (session.setAside === 0n || session.dailyLimit === 0n) continue;
      const key = session.sessionId.toString(10);
      seen.add(key);
      cache.set(key, session);
      ledger.startFrom(session);
    }
    for (const key of cache.keys()) {
      if (!seen.has(key)) cache.delete(key);
    }
  }

  function chain(): ChainView {
    const secondsBehind = Math.max(0, now() - options.sessions.lastBlockTime());
    return { secondsBehind, takingCalls: secondsBehind <= MAX_CHAIN_AGE_SECONDS };
  }

  /** The chain's day, by the last block read. See `AllowanceLedger.remaining` for why not the clock's. */
  function today(): number {
    return dayOf(options.sessions.lastBlockTime());
  }

  let catchingUp: Promise<void> | undefined;

  /**
   * Refuses every call while the last block read is too old, after one more try at reading the chain.
   *
   * The try is for a process that was put to sleep, which some hosts do between requests. Its first call would
   * otherwise be refused with nothing wrong. Calls that arrive together share it.
   */
  async function assertChainInView(): Promise<void> {
    if (chain().takingCalls) return;
    catchingUp ??= refresh().finally(() => {
      catchingUp = undefined;
    });
    await stillPending(catchingUp, CATCH_UP_MS);
    if (!chain().takingCalls) throw new GateRejection("chain_unavailable");
  }

  await refresh();

  return {
    ledger,
    nonces,
    refresh,
    chain,
    assertChainInView,
    forward,
    price(request) {
      const target = canonicalTargetOf(request, options.publicOrigin);
      if (target === undefined) return undefined;
      const { method, path } = target;
      const units = sold.unitsFor(method, path);
      return units === undefined ? undefined : { method, path, units };
    },
    terms: {
      origin: options.publicOrigin,
      routes: sold.routes,
      chargesErrors,
      identifiesBuyer: options.identifyBuyer === true,
    },
    session: (sessionId) => cache.get(sessionId.toString(10)),
    snapshot() {
      return [...cache.values()].map((session) => {
        const usage = ledger.usageOf(session.sessionId);
        return {
          sessionId: session.sessionId.toString(10),
          pricePerCall: session.pricePerCall.toString(10),
          remaining: ledger.remaining(session, today()).toString(10),
          callsLeft: ledger.callsLeft(session, today()).toString(10),
          reported: usage.reported.toString(10),
          unsettled: usage.unsettled.toString(10),
        };
      });
    },
    persist,
    async handle(request) {
      // Before anything about the session. One opened since the last read is not known here, and to say so would
      // send its buyer looking for a mistake of their own.
      await assertChainInView();
      const nowSeconds = now();
      const verified = await verifyRequest(request, {
        chainId: options.chainId,
        vault: options.vault,
        publicOrigin: options.publicOrigin,
        lookup: (sessionId) => cache.get(sessionId.toString(10)),
        nonces,
        nowSeconds,
      });

      const { method, path } = verified.message;
      const units = sold.unitsFor(method, path);
      if (units === undefined) throw new GateRejection("route_not_served");
      // The session is open, and what it can pay has not been decrypted yet. Nothing is served on a guess.
      if (!isReadable(verified.session)) throw new GateRejection("session_not_ready");

      // Reserved before the request is dispatched, so the gate never has more calls in flight for a
      // session than it can pay for. See AllowanceLedger for why checking after serving is wrong.
      const reservation = ledger.reserve(verified.session, today(), units);
      if (reservation === null) {
        const waits = ledger.canPayAnotherDay(verified.session, units);
        throw new GateRejection(waits ? "daily_limit_reached" : "allowance_exhausted");
      }

      return dispatch(verified, reservation, request, { method, path, units });
    },
  };

  async function dispatch(
    { session, message }: VerifiedRequest,
    reservation: Reservation,
    request: IncomingRequest,
    call: PricedCall,
  ): Promise<GateResult> {
    let answered: Answered;
    try {
      answered = await forward(request, call, session);
    } catch (error) {
      ledger.release(reservation);
      throw error;
    }
    const { answer, charged } = answered;
    if (charged) ledger.owe(reservation);
    else ledger.release(reservation);
    const { sessionId } = session;
    // Taken now. By the time the answer has been passed on, other calls may have been charged.
    const sessionTotal = ledger.cumulative(sessionId);
    const writeDown = () => file.charged(sessionId, ledger.cumulative(sessionId));
    // Before the answer goes out, so that a gate that is killed has lost no call it was to be paid for. But not for
    // long: a disk that is full or stuck is the seller's trouble, and saving the whole state will fail and say so.
    if (charged) await stillPending(writeDown(), WRITE_DOWN_MS);

    const { receipts } = options;
    const hash = receipts === undefined ? undefined : createHash("sha256");
    const response = watchBody(answer, {
      onPart: (part) => void hash?.update(part),
      onEnd() {
        if (hash === undefined) return;
        receipts?.note(message, {
          status: answer.status,
          bodySha256: `0x${hash.digest("hex")}`,
          units: charged ? call.units : 0n,
          sessionTotal,
        });
      },
      onBroken() {
        ledger.release(reservation);
        if (charged) void writeDown().catch(() => {});
      },
    });
    return { response, sessionId, charged };
  }

  /**
   * Throws when the request never reached the API, or came back with nothing the caller could use. Nothing was
   * served then, and nothing is owed.
   */
  async function forward(
    request: IncomingRequest,
    { method, path, units }: PricedCall,
    caller: Caller,
  ): Promise<Answered> {
    let response: Response | undefined;
    try {
      response = await fetchImpl(upstream.address(path), upstream.request(request, caller));
      const { answer, leadsTo } = upstream.answer(response, request, path);
      // A request sent on to another path is paid for there, or one answer would cost two calls. Only
      // if it costs at least as much there: otherwise a dear route that answers with a redirect could
      // be used for nothing, or for the price of a cheap one.
      const paidThere = leadsTo !== undefined && (sold.unitsFor(method, leadsTo) ?? 0n) >= units;
      const charged = isCharged(answer.status, chargesErrors) && !paidThere;
      answer.headers.set(CHARGED_HEADER, charged ? units.toString(10) : "0");
      return { answer, charged };
    } catch (error) {
      void response?.body?.cancel().catch(() => {});
      throw error;
    }
  }
}

/**
 * Whether an answer is one the buyer pays for.
 *
 * A 5xx is the seller's fault, and so is a 401: the credential the API turned down is the gate's,
 * and the caller has none to correct. Any other 4xx is a request that got nowhere, which is free
 * unless the seller says otherwise. A client that timed out may still be charged, because the
 * request was served.
 */
function isCharged(status: number, chargesErrors: boolean): boolean {
  if (status >= 500 || status === 401) return false;
  return status < 400 || chargesErrors;
}

/** How much longer the API may be kept waiting by its caller than it kept the caller waiting. */
const PATIENCE_MS = 1_000;

interface BodyWatcher {
  onPart(part: Uint8Array): void;
  /** All of it has been passed on. Called before the caller can see that it has. */
  onEnd(): void;
  onBroken(): void;
}

/**
 * Passes a body through, and reports each part, the end, and whether the upstream broke off before that.
 *
 * The body is not held back to find out first, or a streamed answer would only arrive once it was
 * complete. A caller who stops reading is a different case, and not reported: the API was serving
 * them, and giving the charge back would make every call free to anyone who hung up on the last byte.
 *
 * Nor is a break the caller brought about. Servers drop a connection that takes nothing for a while,
 * so someone who read most of a large answer and then sat still could have it for nothing. The time
 * spent waiting on each side says which of the two it was.
 */
function watchBody(response: Response, { onPart, onEnd, onBroken }: BodyWatcher): Response {
  if (response.body === null) {
    onEnd();
    return response;
  }
  const reader = response.body.getReader();
  let abandoned = false;
  let onApi = 0;
  let onCaller = 0;
  let since = performance.now();
  const lap = (): number => {
    const from = since;
    since = performance.now();
    return since - from;
  };

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      onCaller += lap();
      try {
        chunk = await reader.read();
        onApi += lap();
      } catch (error) {
        onApi += lap();
        if (!abandoned && onCaller <= onApi + PATIENCE_MS) onBroken();
        controller.error(error);
        return;
      }
      if (abandoned) return;
      if (chunk.done) {
        onEnd();
        controller.close();
      } else {
        onPart(chunk.value);
        controller.enqueue(chunk.value);
      }
    },
    async cancel(reason) {
      abandoned = true;
      await reader.cancel(reason);
    },
  });

  return new Response(body as unknown as BodyInit, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function assertVault(vault: Address): void {
  if (!/^0x[0-9a-fA-F]{40}$/.test(vault)) {
    throw new GateStartupError("The vault address is not an address.");
  }
  if (/^0x0{40}$/.test(vault)) {
    throw new GateStartupError(
      "The vault address is zero. A gate with no vault finds no sessions, serves nothing and charges nothing, which looks like an outage with no cause.",
    );
  }
}

function assertOrigin(origin: string): void {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new GateStartupError(`publicOrigin must be a URL, and ${origin} is not.`);
  }
  if (parsed.origin !== origin) {
    throw new GateStartupError(
      `publicOrigin must be exactly an origin, with no path, and in canonical form: ${parsed.origin}, not ${origin}.`,
    );
  }
}

function restoreLedger(ledger: AllowanceLedger, state: PersistedState): void {
  const ids = new Set([...Object.keys(state.reported), ...Object.keys(state.unsettled)]);
  for (const id of ids) {
    const usage: Usage = {
      reported: BigInt(state.reported[id] ?? "0"),
      unsettled: BigInt(state.unsettled[id] ?? "0"),
    };
    ledger.setUsage(BigInt(id), usage);
  }
}

function buildState(
  vault: string,
  apiId: bigint,
  ledger: AllowanceLedger,
  nonces: NonceSet,
  nowSeconds: number,
): PersistedState {
  const reported: Record<string, string> = {};
  const unsettled: Record<string, string> = {};
  for (const sessionId of ledger.sessionIds()) {
    const usage = ledger.usageOf(sessionId);
    const key = sessionId.toString(10);
    if (usage.reported !== 0n) reported[key] = usage.reported.toString(10);
    if (usage.unsettled !== 0n) unsettled[key] = usage.unsettled.toString(10);
  }
  return {
    version: STATE_VERSION,
    vault,
    apiId: apiId.toString(10),
    reported,
    unsettled,
    nonces: nonces.entries(nowSeconds),
  };
}
