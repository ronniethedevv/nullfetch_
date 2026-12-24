import { createNullFetchClient } from "@nullfetch/client";
import type { NullFetchClient, NullFetchRequestInit } from "@nullfetch/client";
import { privateKeyToAccount } from "viem/accounts";
import type { Address } from "viem";
import type { SessionSource } from "../src/gate.ts";
import type { SessionRecord } from "../src/sessions.ts";
import type { IncomingRequest } from "../src/verify.ts";

export const SESSION_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
export const SESSION_ACCOUNT = privateKeyToAccount(SESSION_KEY);
export const OTHER_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" as const;
export const VAULT = "0x1111111111111111111111111111111111111111" as const satisfies Address;
export const ORIGIN = "https://gate.example.com";
export const CHAIN_ID = 97;
export const API_ID = 3n;
export const PRICE = 1_000n;

/**
 * A session the tests can bend.
 *
 * `setAside` and `spent` take an explicit `undefined`, which is how a session that the settler has
 * not decrypted yet looks, and the gate has to treat that as "nothing available" rather than zero.
 */
type SessionOverrides = Partial<Omit<SessionRecord, "setAside" | "spent">> & {
  setAside?: bigint | undefined;
  spent?: bigint | undefined;
};

export function makeSession(overrides: SessionOverrides = {}): SessionRecord {
  const base: SessionRecord = {
    sessionId: 7n,
    buyer: "0x2222222222222222222222222222222222222222",
    apiId: API_ID,
    sessionKey: SESSION_ACCOUNT.address,
    pricePerCall: PRICE,
    expiresAt: 2_000_000_000n,
    revokedAt: 0n,
    closed: false,
    setAside: 10_000n,
    spent: 0n,
  };

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      // An explicit undefined means "not decrypted yet", which is an absent property, not a zero.
      delete base[key as keyof SessionRecord];
    } else {
      Object.assign(base, { [key]: value });
    }
  }
  return base;
}

/**
 * A session source that answers from an array the test can change between refreshes.
 *
 * Its last block is always recent enough, whatever clock the test runs on, unless the test sets one.
 */
export function fakeSource(sessions: SessionRecord[]) {
  const source = {
    sessions,
    lastBlock: Number.POSITIVE_INFINITY,
    lastBlockTime: () => source.lastBlock,
    async snapshot() {
      return source.sessions;
    },
  };
  return source satisfies SessionSource;
}

export function makeClient(
  options: { now: () => number; key?: string; origin?: string } = { now: () => 1_700_000_000 },
): NullFetchClient {
  return createNullFetchClient({
    session: `7:${options.key ?? SESSION_KEY}`,
    origin: options.origin ?? ORIGIN,
    chainId: CHAIN_ID,
    vault: VAULT,
    now: options.now,
  });
}

/** Signs a request and shapes it as the gate receives it. */
export async function signed(
  client: NullFetchClient,
  path: string,
  init: NullFetchRequestInit = {},
): Promise<IncomingRequest> {
  const url = `${ORIGIN}${path}`;
  const request = await client.sign(url, init);
  const headers = new Headers(request.headers);
  const body = bodyBytes(init.body);
  return { method: request.method, target: path, headers, body };
}

export function bodyBytes(body: NullFetchRequestInit["body"]): Uint8Array | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body.length === 0 ? undefined : new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  throw new Error("test bodies are strings or bytes");
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}
