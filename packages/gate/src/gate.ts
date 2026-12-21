import type { Address } from "viem";
import { AllowanceLedger } from "./allowance.ts";
import type { Reservation, Usage } from "./allowance.ts";
import { GateRejection, GateStartupError } from "./errors.ts";
import { NonceSet } from "./nonces.ts";
import { loadState, saveState } from "./state.ts";
import type { PersistedState } from "./state.ts";
import type { SessionRecord } from "./sessions.ts";
import { verifyRequest } from "./verify.ts";
import type { IncomingRequest } from "./verify.ts";

/** Headers a proxy must not copy to the upstream. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

/** Where sessions come from. The chain reader implements this; tests pass a fake. */
export interface SessionSource {
  /** Every session of this gate's API that the source knows about. */
  snapshot(): Promise<SessionRecord[]>;
}

export interface GateOptions {
  chainId: number;
  vault: Address;
  apiId: bigint;
  /** The gate's own public origin, as the signed `origin` field must read. */
  publicOrigin: string;
  /** Where a verified request is forwarded. */
  upstreamUrl: string;
  sessions: SessionSource;
  /** Path to the restart state file. */
  statePath: string;
  /** Defaults to the global fetch. The seller's own traffic is direct; only agents route. */
  fetch?: typeof globalThis.fetch;
  /** Unix seconds. Injectable so tests do not depend on the clock. */
  now?: () => number;
}

export interface GateResult {
  response: Response;
  sessionId: bigint;
  /** True when this call was metered. A 5xx or a transport failure is not charged. */
  charged: boolean;
}

export interface GateSnapshotEntry {
  sessionId: string;
  pricePerCall: string;
  remaining: string;
  callsLeft: string;
  reported: string;
  unsettled: string;
}

export interface Gate {
  /** Verifies, reserves, forwards and meters one request. Throws `GateRejection` on refusal. */
  handle(request: IncomingRequest): Promise<GateResult>;
  /** Reloads sessions from the source. The poll loop calls this; tests call it directly. */
  refresh(): Promise<void>;
  /** Writes the restart state. */
  persist(): Promise<void>;
  session(sessionId: bigint): SessionRecord | undefined;
  /** Every session the gate serves, with what each has left. No handles, no keys. */
  snapshot(): GateSnapshotEntry[];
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

  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const ledger = new AllowanceLedger();
  const nonces = new NonceSet(now());
  const cache = new Map<string, SessionRecord>();

  const restored = await loadState(options.statePath, options.apiId);
  restoreLedger(ledger, restored);
  nonces.restore(restored.nonces, now());

  async function refresh(): Promise<void> {
    const sessions = await options.sessions.snapshot();
    const seen = new Set<string>();
    for (const session of sessions) {
      if (session.apiId !== options.apiId) continue;
      // A session with nothing set aside cannot pay for a call, so holding it would only let empty
      // sessions fill the cache.
      if (session.setAside !== undefined && session.setAside === 0n) continue;
      const key = session.sessionId.toString(10);
      seen.add(key);
      cache.set(key, session);
    }
    for (const key of cache.keys()) {
      if (!seen.has(key)) cache.delete(key);
    }
  }

  await refresh();

  return {
    ledger,
    nonces,
    refresh,
    session: (sessionId) => cache.get(sessionId.toString(10)),
    snapshot() {
      return [...cache.values()].map((session) => {
        const usage = ledger.usageOf(session.sessionId);
        return {
          sessionId: session.sessionId.toString(10),
          pricePerCall: session.pricePerCall.toString(10),
          remaining: ledger.remaining(session).toString(10),
          callsLeft: ledger.callsLeft(session).toString(10),
          reported: usage.reported.toString(10),
          unsettled: usage.unsettled.toString(10),
        };
      });
    },
    async persist() {
      await saveState(options.statePath, buildState(options.apiId, ledger, nonces, now()));
    },
    async handle(request) {
      const nowSeconds = now();
      const verified = await verifyRequest(request, {
        chainId: options.chainId,
        vault: options.vault,
        publicOrigin: options.publicOrigin,
        lookup: (sessionId) => cache.get(sessionId.toString(10)),
        nonces,
        nowSeconds,
      });

      // Reserved before the request is dispatched, so the gate never has more calls in flight for a
      // session than it can pay for. See AllowanceLedger for why checking after serving is wrong.
      const reservation = ledger.reserve(verified.session);
      if (reservation === null) throw new GateRejection("allowance_exhausted");

      return dispatch(verified.session, reservation, request);
    },
  };

  async function dispatch(
    session: SessionRecord,
    reservation: Reservation,
    request: IncomingRequest,
  ): Promise<GateResult> {
    let response: Response;
    try {
      response = await fetchImpl(options.upstreamUrl, buildUpstreamRequest(request));
    } catch (error) {
      // The request never reached the upstream, so nothing was served and nothing is owed.
      ledger.release(reservation);
      throw error;
    }

    // Metered only when the upstream answered below 500. A 5xx is the seller's fault, not the
    // buyer's. A client that timed out may still be charged, because the request was served.
    if (response.status >= 500) {
      ledger.release(reservation);
      return { response, sessionId: session.sessionId, charged: false };
    }

    return { response, sessionId: session.sessionId, charged: true };
  }
}

function buildUpstreamRequest(request: IncomingRequest): RequestInit {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) continue;
    // The NF-REQ-1 headers are for the gate. Forwarding them would hand the upstream a session id
    // and a signature it has no use for and might log.
    if (lower.startsWith("x-nf-")) continue;
    headers.set(name, value);
  }
  // A compressed answer would have to be decoded before anything could be checked against it.
  headers.set("accept-encoding", "identity");

  const init: RequestInit = { method: request.method, headers, redirect: "error" };
  if (request.body !== undefined && request.body.byteLength > 0) {
    init.body = request.body as unknown as BodyInit;
  }
  return init;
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

function buildState(apiId: bigint, ledger: AllowanceLedger, nonces: NonceSet, nowSeconds: number): PersistedState {
  const reported: Record<string, string> = {};
  const unsettled: Record<string, string> = {};
  for (const sessionId of ledger.sessionIds()) {
    const usage = ledger.usageOf(sessionId);
    const key = sessionId.toString(10);
    if (usage.reported !== 0n) reported[key] = usage.reported.toString(10);
    if (usage.unsettled !== 0n) unsettled[key] = usage.unsettled.toString(10);
  }
  return {
    version: 1,
    apiId: apiId.toString(10),
    reported,
    unsettled,
    nonces: nonces.entries(nowSeconds),
  };
}
