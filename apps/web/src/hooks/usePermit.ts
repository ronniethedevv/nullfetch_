import { useGrantPermit } from "@zama-fhe/react-sdk";

/**
 * Asks for a permit, one at a time across the whole app.
 *
 * The SDK reads the permits it has stored, waits for the wallet, and then writes them back. Two of
 * those at once each work from the list without the other, so the second signature undid the first:
 * pressing Show and Deposit together hid the balance again. The scope makes the second wait its turn,
 * and it then adds to what the first one stored.
 */
export function usePermit(): ReturnType<typeof useGrantPermit> {
  return useGrantPermit({ scope: { id: "permit" } });
}
