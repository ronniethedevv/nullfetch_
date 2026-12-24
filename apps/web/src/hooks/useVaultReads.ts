import { keepPreviousData } from "@tanstack/react-query";
import { useReadContract, useReadContracts } from "wagmi";
import type { Address, Hex } from "viem";
import { VAULT_ABI } from "../lib/vault.ts";
import type { Api, Session } from "../lib/vault.ts";

/**
 * Reads of the vault.
 *
 * Sessions and APIs are enumerated through `sessionCount` and `apiCount` and then read with one
 * multicall, rather than by filtering `SessionOpened` logs. Logs would be cheaper, but public BSC
 * testnet endpoints cap `eth_getLogs` ranges and a demo that breaks on a rate limit is worse than
 * one that does a little more work. The counts are small by construction: `MAX_LIVE_SESSIONS`
 * bounds what one buyer can have open against one API.
 *
 * One more session or API makes the multicall a different one, with no answer yet. The list it had
 * stays until then, or approving an app would clear the page and say there are none.
 */
export interface VaultReads {
  isLoading: boolean;
  error: Error | null;
}

export interface SessionWithId extends Session {
  sessionId: bigint;
}

export interface ApiWithId extends Api {
  apiId: bigint;
}

/** The settlement window, read from the contract rather than assumed. */
export function useGrace(vault: Address | undefined): bigint | undefined {
  const { data } = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "GRACE",
    query: { enabled: vault !== undefined, staleTime: Infinity },
  });
  return typeof data === "bigint" ? data : undefined;
}

/** The buyer's encrypted free balance, as a handle. Decrypting it is a separate, gated step. */
export function useConfidentialBalanceHandle(
  vault: Address | undefined,
  account: Address | undefined,
): Hex | undefined {
  const { data } = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "confidentialBalanceOf",
    args: account === undefined ? undefined : [account],
    query: { enabled: vault !== undefined && account !== undefined },
  });
  return typeof data === "string" ? (data as Hex) : undefined;
}

export function useApis(vault: Address | undefined): VaultReads & { apis: ApiWithId[] } {
  const count = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "apiCount",
    query: { enabled: vault !== undefined },
  });

  const ids = rangeFrom(count.data);
  const reads = useReadContracts({
    contracts: ids.map((apiId) => ({
      address: vault as Address,
      abi: VAULT_ABI,
      functionName: "getApi" as const,
      args: [apiId] as const,
    })),
    query: { enabled: vault !== undefined && ids.length > 0, placeholderData: keepPreviousData },
  });

  const apis: ApiWithId[] = [];
  reads.data?.forEach((entry, index) => {
    const apiId = ids[index];
    if (entry.status !== "success" || apiId === undefined) return;
    apis.push({ apiId, ...(entry.result as Api) });
  });

  return {
    apis,
    isLoading: count.isLoading || reads.isLoading,
    error: count.error ?? reads.error ?? null,
  };
}

/**
 * Every session on the vault, newest first.
 *
 * Both dashboards need the same list: a buyer wants their own rows, a seller wants a count of what
 * is live against each of their APIs, and `liveSessionCount` on the contract is per buyer per API
 * rather than a total. Reading once and filtering twice keeps it to one multicall.
 */
export function useAllSessions(vault: Address | undefined): VaultReads & { sessions: SessionWithId[] } {
  const count = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "sessionCount",
    query: { enabled: vault !== undefined },
  });

  const ids = rangeFrom(count.data);
  const reads = useReadContracts({
    contracts: ids.map((sessionId) => ({
      address: vault as Address,
      abi: VAULT_ABI,
      functionName: "getSession" as const,
      args: [sessionId] as const,
    })),
    query: { enabled: vault !== undefined && ids.length > 0, placeholderData: keepPreviousData },
  });

  const sessions: SessionWithId[] = [];
  reads.data?.forEach((entry, index) => {
    const sessionId = ids[index];
    if (entry.status !== "success" || sessionId === undefined) return;
    sessions.push({ sessionId, ...(entry.result as Session) });
  });
  sessions.reverse();

  return {
    sessions,
    isLoading: count.isLoading || reads.isLoading,
    error: count.error ?? reads.error ?? null,
  };
}

/** The sessions one buyer opened. */
export function useBuyerSessions(
  vault: Address | undefined,
  buyer: Address | undefined,
): VaultReads & { sessions: SessionWithId[] } {
  const all = useAllSessions(vault);
  return { ...all, sessions: all.sessions.filter((session) => sameAddress(session.buyer, buyer)) };
}

/** The seller's encrypted revenue, as a handle. Only that seller can decrypt it. */
export function useConfidentialRevenueHandle(
  vault: Address | undefined,
  account: Address | undefined,
): Hex | undefined {
  const { data } = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "confidentialRevenueOf",
    args: account === undefined ? undefined : [account],
    query: { enabled: vault !== undefined && account !== undefined },
  });
  return typeof data === "string" ? (data as Hex) : undefined;
}

/** The contract's own limit on a name or an endpoint, so the form refuses before the chain does. */
export function useMaxTextBytes(vault: Address | undefined): bigint | undefined {
  const { data } = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "MAX_TEXT_BYTES",
    query: { enabled: vault !== undefined, staleTime: Infinity },
  });
  return typeof data === "bigint" ? data : undefined;
}

/**
 * Addresses from the chain are checksummed and a connected account may not be, so both sides are
 * lowercased. A case-sensitive compare here shows a buyer or a seller an empty list.
 */
export function sameAddress(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false;
  return left.toLowerCase() === right.toLowerCase();
}

/** Ids run 1..count, because both counters are pre-incremented and never reuse an id. */
export function rangeFrom(count: unknown): bigint[] {
  if (typeof count !== "bigint" || count <= 0n) return [];
  // A guard, not a limit anyone should hit: a buyer with thousands of sessions would otherwise
  // build a multicall large enough to be refused by the RPC.
  const capped = count > 500n ? 500n : count;
  const ids: bigint[] = [];
  for (let id = 1n; id <= capped; id += 1n) ids.push(id);
  return ids;
}
