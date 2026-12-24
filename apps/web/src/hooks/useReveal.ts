import { useCallback } from "react";
import { useQueries } from "@tanstack/react-query";
import { useHasPermit, useZamaSDK } from "@zama-fhe/react-sdk";
import { useAccount } from "wagmi";
import type { Address, Hex } from "viem";
import { amountOf, amountQueries, isLiveHandle } from "../lib/amounts.ts";
import type { Amount, AmountRead } from "../lib/amounts.ts";
import { usePermit } from "./usePermit.ts";

/**
 * Revealing encrypted numbers, on a tap and never before.
 *
 * The rule from the UI spec: nothing prompts a wallet on page load. `useHasPermit` is a query and
 * asks for no signature, so the whole reveal is gated on it; the permit is only requested when the
 * buyer presses Show. The permit names the vault and nothing else, and the provider sets a one-day
 * TTL, which is what makes the label "unlocks your numbers for 24 hours" true. A permit naming no
 * contracts would be valid for every contract, which is not what a buyer agreed to.
 *
 * Each number is a query of its own, keyed on its handle, so a revealed value is cached for the
 * session and a second Show costs nothing. A handle changes when its number does, which asks for the
 * new one by itself and leaves the others on the screen.
 */
export interface Reveal {
  /** True once the permit exists. Nothing is asked for before that. */
  unlocked: boolean;
  /** A signature is being asked for. */
  busy: boolean;
  /** Why there is no signature, when one was asked for and not given. */
  error: Error | null;
  /** True while a number on the page has not been made readable yet. */
  waiting: boolean;
  /** The number behind a handle, or why there is none. */
  read: (handle: Hex | undefined) => Amount;
  /** Asks for the permit. Call it from a click handler, never from an effect. */
  unlock: () => void;
}

export function useReveal(vault: Address | undefined, handles: readonly Hex[]): Reveal {
  const sdk = useZamaSDK();
  const { address, chainId } = useAccount();
  const contracts = vault === undefined ? [] : [vault];
  const permit = useHasPermit({ contractAddresses: contracts }, { enabled: vault !== undefined });
  const grant = usePermit();

  const unlocked = permit.data === true;
  // Two apps approved in one block can start from the same handle, and one question answers both.
  const live = [...new Set(handles.filter(isLiveHandle))];
  const queries = useQueries({
    queries:
      vault === undefined
        ? []
        : amountQueries({
            sdk,
            account: address === undefined || chainId === undefined ? undefined : { address, chainId },
            vault,
            handles: live,
            unlocked,
            onPermitGone: () => void permit.refetch(),
          }),
  });
  const reads = new Map<Hex, AmountRead | undefined>(live.map((handle, index) => [handle, queries[index]]));
  const read = (handle: Hex | undefined): Amount =>
    amountOf(handle, unlocked && handle !== undefined ? reads.get(handle) : undefined);

  const unlock = useCallback(() => {
    if (vault === undefined) return;
    if (permit.data !== true) grant.mutate([vault]);
  }, [vault, permit.data, grant]);

  return {
    unlocked,
    busy: grant.isPending,
    error: grant.error,
    waiting: live.some((handle) => read(handle) === "waiting"),
    read,
    unlock,
  };
}
