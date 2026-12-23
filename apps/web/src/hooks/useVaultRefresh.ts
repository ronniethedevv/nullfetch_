import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** Long enough for an endpoint's slowest node to have the block. */
const SECOND_LOOK_MS = 4_000;

/**
 * Reads the vault again, for after a transaction.
 *
 * All of it rather than the part a card knows about. A deposit changes the balance and opening an app
 * changes both the balance and the list, and when each card refreshed what it thought it had
 * touched, a deposit went through and the balance above it stayed where it was.
 *
 * Twice, because a public endpoint is several nodes and the first answer can come from one that does
 * not have the block yet.
 */
export function useVaultRefresh(): () => void {
  const queries = useQueryClient();
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);

  return useCallback(() => {
    const read = (): void => void queries.invalidateQueries({ predicate: ({ queryKey }) => isChainRead(queryKey) });
    read();
    clearTimeout(later.current);
    later.current = setTimeout(read, SECOND_LOOK_MS);
  }, [queries]);
}

/** wagmi files `useReadContract` under `readContract` and `useReadContracts` under `readContracts`. */
export function isChainRead(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === "readContract" || queryKey[0] === "readContracts";
}
