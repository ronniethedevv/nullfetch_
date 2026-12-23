import { GATE_ERROR_HELP, parseSessionString } from "@nullfetch/client";
import { VAULT_ABI } from "@nullfetch/gate/src/vault-abi.ts";
import { createPublicClient, http } from "viem";
import type { Address } from "viem";
import { UsageError } from "./options.ts";

/** What the vault says about a session. The amounts in it are encrypted, and not asked for. */
export interface SessionOnChain {
  apiId: bigint;
  sessionKey: Address;
  expiresAt: bigint;
  revokedAt: bigint;
  closed: boolean;
}

export interface ListingOnChain {
  name: string;
  endpoint: string;
}

export interface VaultReader {
  session(sessionId: bigint): Promise<SessionOnChain>;
  listing(apiId: bigint): Promise<ListingOnChain>;
}

export interface Seller {
  /** The seller's own words, from the chain. Anyone can register any name. */
  name: string;
  origin: string;
}

/**
 * Which seller a session pays, and whether it still can.
 *
 * The session string has a number and a key in it and no address, so the address comes from the
 * listing the session was opened against. That leaves the buyer one thing to paste, and nobody a
 * way to have them sign for a seller they did not approve.
 */
export async function findSeller(
  session: string,
  vault: VaultReader,
  now: () => number = () => Math.floor(Date.now() / 1000),
): Promise<Seller> {
  const { sessionId, address } = parseSessionString(session);
  let record: SessionOnChain;
  let listing: ListingOnChain;
  try {
    record = await vault.session(sessionId);
    listing = await vault.listing(record.apiId);
  } catch {
    // Not the cause itself: an RPC error quotes the address it was sent to, which can hold a key.
    throw new UsageError(
      `Session ${sessionId} could not be read from the vault. Either it does not exist, or the RPC endpoint did not answer.`,
    );
  }

  if (record.sessionKey.toLowerCase() !== address.toLowerCase()) {
    throw new UsageError(`That is not the key session ${sessionId} was opened with. Copy the whole string again.`);
  }
  if (record.closed) throw new UsageError(`Session ${sessionId} is closed. Open a new one.`);
  if (record.revokedAt !== 0n) throw new UsageError(GATE_ERROR_HELP.session_revoked);
  if (record.expiresAt <= BigInt(now())) throw new UsageError(GATE_ERROR_HELP.session_expired);

  if (!URL.canParse(listing.endpoint)) {
    throw new UsageError("The seller's listing has no address that can be called.");
  }
  return { name: listing.name, origin: new URL(listing.endpoint).origin };
}

export function readVault(vault: Address, rpcUrl: string): VaultReader {
  const client = createPublicClient({ transport: http(rpcUrl) });
  return {
    session: (id) => client.readContract({ address: vault, abi: VAULT_ABI, functionName: "getSession", args: [id] }),
    listing: (id) => client.readContract({ address: vault, abi: VAULT_ABI, functionName: "getApi", args: [id] }),
  };
}
