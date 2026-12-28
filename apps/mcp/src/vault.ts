import { VAULT_ABI } from "@nullfetch/gate/src/vault-abi.ts";
import { nymHttpTransport } from "@nullfetch/nym/src/transport.ts";
import { createPublicClient, http } from "viem";
import type { Address } from "viem";
import { bscTestnet } from "viem/chains";

/** A session as the vault has it. The amounts in it are encrypted, and are left out here. */
export interface Session {
  sessionId: bigint;
  buyer: Address;
  apiId: bigint;
  sessionKey: Address;
  pricePerCall: bigint;
  expiresAt: bigint;
  revokedAt: bigint;
  closed: boolean;
}

/** A listing. Anyone can register one, under any name and address. */
export interface Listing {
  apiId: bigint;
  name: string;
  endpoint: string;
  pricePerCall: bigint;
  active: boolean;
  /** The key that settles its sessions, and that its receipts have to be signed with. */
  settler: Address;
}

export interface VaultReader {
  /** Every session opened for one of these keys, oldest first, whoever opened it. */
  sessionsOf(keys: readonly Address[]): Promise<Session[]>;
  /** Every listing, oldest first. */
  listings(): Promise<Listing[]>;
  listing(apiId: bigint): Promise<Listing | undefined>;
}

/** @param routed  The mixnet's `fetch`, when the chain is to be read through it. */
export function readVault(address: Address, rpcUrl: string, routed?: typeof globalThis.fetch): VaultReader {
  const transport = routed === undefined ? http(rpcUrl) : nymHttpTransport(rpcUrl, routed);
  const client = createPublicClient({ chain: bscTestnet, transport });
  const vault = { address, abi: VAULT_ABI } as const;
  /** Which key each session was opened for. That never changes, so each is looked up once. */
  const keyOf = new Map<bigint, string>();

  async function sessions(ids: readonly bigint[]): Promise<Session[]> {
    if (ids.length === 0) return [];
    const found = await client.multicall({
      contracts: ids.map((id) => ({ ...vault, functionName: "getSession" as const, args: [id] as const })),
      allowFailure: false,
      batchSize: 16_384,
    });
    return found.map((session, index) => ({ ...session, sessionId: ids[index] as bigint }));
  }

  async function listings(ids: readonly bigint[]): Promise<Listing[]> {
    if (ids.length === 0) return [];
    const found = await client.multicall({
      contracts: ids.map((id) => ({ ...vault, functionName: "getApi" as const, args: [id] as const })),
      allowFailure: false,
      batchSize: 16_384,
    });
    return found.map((listing, index) => ({ ...listing, apiId: ids[index] as bigint }));
  }

  return {
    // By reading the sessions, as the web app does. The vault has no index by key, and public RPC
    // endpoints limit how far back a search through its events may go.
    async sessionsOf(keys) {
      const count = await client.readContract({ ...vault, functionName: "sessionCount" });
      const unseen = range(count).filter((id) => !keyOf.has(id));
      for (const session of await sessions(unseen)) keyOf.set(session.sessionId, session.sessionKey.toLowerCase());

      const wanted = new Set(keys.map((key) => key.toLowerCase()));
      return sessions(range(count).filter((id) => wanted.has(keyOf.get(id) as string)));
    },
    listings: async () => listings(range(await client.readContract({ ...vault, functionName: "apiCount" }))),
    async listing(apiId) {
      const count = await client.readContract({ ...vault, functionName: "apiCount" });
      return apiId >= 1n && apiId <= count ? (await listings([apiId]))[0] : undefined;
    },
  };
}

/** Ids count up from 1. */
function range(count: bigint): bigint[] {
  return Array.from({ length: Number(count) }, (_, index) => BigInt(index + 1));
}
