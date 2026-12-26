import { keepPreviousData } from "@tanstack/react-query";
import { useReadContract, useReadContracts } from "wagmi";
import type { Address, Hex } from "viem";
import { VAULT_ABI } from "../lib/vault.ts";
import type { Api, Session } from "../lib/vault.ts";

/**
 * How often what someone else can change is read again, while the page is in front.
 *
 * A seller settles, a buyer approves an app, a refund arrives. Nobody should have to reload the page to find out what
 * an app has spent.
 */
const AGAIN_MS = 30_000;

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
    query: { enabled: vault !== undefined && account !== undefined, refetchInterval: AGAIN_MS },
  });
  return typeof data === "string" ? (data as Hex) : undefined;
}

export function useApis(vault: Address | undefined): VaultReads & { apis: ApiWithId[] } {
  const count = useReadContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "apiCount",
    query: { enabled: vault !== undefined, refetchInterval: AGAIN_MS },
  });

  const ids = idsUpTo(count.data, "oldest");
  const reads = useReadContracts({
    contracts: ids.map((apiId) => ({
      address: vault as Address,
      abi: VAULT_ABI,
      functionName: "getApi" as const,
      args: [apiId] as const,
    })),
    batchSize: BATCH_BYTES,
    query: {
      enabled: vault !== undefined && ids.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: AGAIN_MS,
    },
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
    query: { enabled: vault !== undefined, refetchInterval: AGAIN_MS },
  });

  const ids = idsUpTo(count.data, "newest");
  const reads = useReadContracts({
    contracts: ids.map((sessionId) => ({
      address: vault as Address,
      abi: VAULT_ABI,
      functionName: "getSession" as const,
      args: [sessionId] as const,
    })),
    batchSize: BATCH_BYTES,
    query: {
      enabled: vault !== undefined && ids.length > 0,
      placeholderData: keepPreviousData,
      refetchInterval: AGAIN_MS,
    },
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
    query: { enabled: vault !== undefined && account !== undefined, refetchInterval: AGAIN_MS },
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

/** Past this a page would be mostly waiting for a list. */
const MOST = 2_000n;

/** How much goes in one request, in bytes of call data. It is about 450 entries. */
const BATCH_BYTES = 16_384;

/**
 * Ids run 1..count, because both counters are pre-incremented and never reuse an id.
 *
 * Of sessions the newest are kept: money behind one that is not on the page cannot be taken back from
 * it, and it was the one just approved that used to be missing. Of listings the oldest are, because
 * anyone can register any number of them, and must not be able to push a provider off the page.
 */
export function idsUpTo(count: unknown, keep: "newest" | "oldest"): bigint[] {
  if (typeof count !== "bigint" || count <= 0n) return [];
  const length = count > MOST ? MOST : count;
  const first = keep === "newest" ? count - length + 1n : 1n;
  return Array.from({ length: Number(length) }, (_, index) => first + BigInt(index));
}
