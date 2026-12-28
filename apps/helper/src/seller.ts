import { GATE_ERROR_HELP, askSite, isSameListing, parseSessionString } from "@nullfetch/client";
import type { ListingId } from "@nullfetch/client";
import { VAULT_ABI } from "@nullfetch/gate/src/vault-abi.ts";
import { mixnetProblem } from "@nullfetch/nym/src/errors.ts";
import { nymHttpTransport } from "@nullfetch/nym/src/transport.ts";
import { createPublicClient, http } from "viem";
import type { Address } from "viem";
import { UsageError } from "./options.ts";

/** Long enough for a seller that is awake, and short enough to wait for at every start. */
const SITE_TIMEOUT_MS = 5_000;

/** What the vault says about a session. The amounts in it are encrypted, and not asked for. */
export interface SessionOnChain {
  apiId: bigint;
  sessionKey: Address;
  pricePerCall: bigint;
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
  /** Neither is known when the buyer gave the address themselves. */
  apiId?: bigint;
  pricePerCall?: bigint;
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
  } catch (error) {
    // Not the cause itself: an RPC error quotes the address it was sent to, which can hold a key.
    throw new UsageError(
      mixnetProblem(error) ??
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
  const { apiId, pricePerCall } = record;
  return { name: listing.name, origin: new URL(listing.endpoint).origin, apiId, pricePerCall };
}

/**
 * Stops for a listing that its own site does not know.
 *
 * Anyone can list a copy of a real seller, and the real one then refuses every call a session on it
 * signs. Left alone that reads as a fault here, while the budget stays open to whoever made the copy. A
 * site that does not answer proves nothing, so that is left to the first call.
 */
export async function checkSeller(origin: string, listing: ListingId, fetch?: typeof globalThis.fetch): Promise<void> {
  const info = await askSite(origin, { timeoutMs: SITE_TIMEOUT_MS, ...(fetch === undefined ? {} : { fetch }) });
  if (info === undefined || isSameListing(info.listing, listing)) return;
  throw new UsageError(
    `This session pays listing ${listing.apiId}, and ${origin} says that one is not its own. It is a copy, or out of date, so every call would be refused. Revoke the session in the web app to get back what is left of it.`,
  );
}

/** @param routed  The mixnet's `fetch`, when the chain is to be read through it. */
export function readVault(vault: Address, rpcUrl: string, routed?: typeof globalThis.fetch): VaultReader {
  const client = createPublicClient({
    transport: routed === undefined ? http(rpcUrl) : nymHttpTransport(rpcUrl, routed),
  });
  return {
    session: (id) => client.readContract({ address: vault, abi: VAULT_ABI, functionName: "getSession", args: [id] }),
    listing: (id) => client.readContract({ address: vault, abi: VAULT_ABI, functionName: "getApi", args: [id] }),
  };
}
