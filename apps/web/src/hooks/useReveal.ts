import { useCallback } from "react";
import { useDecryptValues, useHasPermit } from "@zama-fhe/react-sdk";
import type { Address, Hex } from "viem";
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
 * Decryption is a query keyed on the handles, so a revealed value is cached for the session and a
 * second Show costs nothing. Handles change after every transaction, which re-runs it by itself.
 */
export interface Reveal {
  /** True once the permit exists; the values below are only meaningful then. */
  unlocked: boolean;
  /** A signature is being asked for, or values are being decrypted. */
  busy: boolean;
  /**
   * Values are being decrypted right now.
   *
   * Separate from `busy` because a screen has to tell "we have not got it yet" apart from "the
   * relayer gave nothing back for this handle". They look the same from the outside and mean
   * opposite things, and showing the second while the first is true calls a buyer's own number
   * unreadable for as long as the request takes.
   */
  loading: boolean;
  error: Error | null;
  /** Decrypted values by handle. A handle the buyer may not read is absent, never zero. */
  values: Readonly<Record<Hex, bigint>>;
  /** Asks for the permit. Call it from a click handler, never from an effect. */
  unlock: () => void;
}

export function useReveal(vault: Address | undefined, handles: readonly Hex[]): Reveal {
  const contracts = vault === undefined ? [] : [vault];
  const permit = useHasPermit({ contractAddresses: contracts }, { enabled: vault !== undefined });
  const grant = usePermit();

  const unlocked = permit.data === true;
  // Zero handles decrypt to nothing, and an unset handle is all zeroes rather than absent, so both
  // are filtered out before the relayer is asked for them.
  const readable = handles.filter((handle) => isLiveHandle(handle));

  const decryption = useDecryptValues(
    vault === undefined ? [] : readable.map((handle) => ({ encryptedValue: handle, contractAddress: vault })),
    { enabled: unlocked && vault !== undefined && readable.length > 0 },
  );

  const unlock = useCallback(() => {
    if (vault === undefined) return;
    if (permit.data !== true) grant.mutate([vault]);
  }, [vault, permit.data, grant]);

  const values = revealedValues(handles, unlocked ? decryption.data : undefined);

  // `loading` deliberately does not depend on whether this page session pressed Show. A permit from
  // an earlier visit is still valid, so the decrypt query can be in flight on first paint with
  // nothing pressed at all, and that is exactly the case the old flag got wrong.
  const loading = unlocked && decryption.isFetching;

  return {
    unlocked,
    busy: grant.isPending || loading,
    loading,
    error: grant.error ?? decryption.error ?? null,
    values,
    unlock,
  };
}

/**
 * What each handle is worth, given what came back from the relayer.
 *
 * An all-zero handle is a row the vault has never written, which is a known zero and not something
 * this account is refused. It is filtered out of the decrypt list, so the relayer says nothing
 * about it, and without this a wallet with no balance pressed Show, signed the permit and was told
 * "not readable by this account" about its own empty balance.
 */
export function revealedValues(
  handles: readonly Hex[],
  decrypted: Record<string, unknown> | undefined,
): Record<Hex, bigint> {
  const values: Record<Hex, bigint> = {};
  for (const handle of handles) {
    if (!isLiveHandle(handle)) values[handle] = 0n;
  }
  if (decrypted !== undefined) {
    for (const [handle, value] of Object.entries(decrypted)) {
      if (typeof value === "bigint") values[handle as Hex] = value;
    }
  }
  return values;
}

/**
 * A handle the contract has never written is 32 zero bytes.
 *
 * Asking the relayer to decrypt one of those fails rather than returning zero, and on a fresh
 * session every handle is one, so this check is what keeps the first reveal from erroring.
 */
export function isLiveHandle(handle: Hex | undefined): handle is Hex {
  return typeof handle === "string" && /^0x[0-9a-fA-F]{64}$/.test(handle) && !/^0x0{64}$/.test(handle);
}
