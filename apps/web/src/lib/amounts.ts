import { NotEntitledError } from "@zama-fhe/sdk";
import type { WalletAccount, ZamaSDK } from "@zama-fhe/sdk";
import { zamaQueryKeys } from "@zama-fhe/sdk/query";
import type { DecryptResult } from "@zama-fhe/sdk/query";
import type { Address, Hex } from "viem";

/**
 * What the page knows about an encrypted amount: the number, or why there is none.
 *
 * - `hidden`: nobody has pressed Show.
 * - `reading`: asked for, with no answer yet.
 * - `waiting`: Zama's network has not made it readable yet, and the page goes on asking.
 * - `refused`: this account may not read it.
 */
export type Amount = bigint | "hidden" | "reading" | "waiting" | "refused";

/** How long one request may take. A number that is ready takes about three seconds. */
export const LIMIT_MS = 15_000;

/** How many requests are out at once. The relayer answers no more than 200 in a second. */
export const AT_ONCE = 64;

/** The pause before asking again. It doubles, up to the longest. */
const FIRST_PAUSE_MS = 4_000;
const LONGEST_PAUSE_MS = 60_000;

/** How many times this account is told "not yours" before the page says so. `amountOf` says why. */
const REFUSALS = 3;

/** The signature has run out. Only a press of Show may ask for another. */
export class PermitGone extends Error {
  constructor() {
    super("The signature that unlocks these numbers has run out.");
    this.name = "PermitGone";
  }
}

export interface AmountsOptions {
  sdk: ZamaSDK;
  account: WalletAccount | undefined;
  vault: Address;
  /** The amounts to read, the most wanted first. */
  handles: readonly Hex[];
  /** Whether there is a permit. Nothing is asked for without one. */
  unlocked: boolean;
  /** Called when a permit that was there is not any more. */
  onPermitGone: () => void;
}

/**
 * One query for each amount.
 *
 * The relayer fails a request as a whole when one number in it is not ready, and a number that has just changed is
 * not, until Zama's network has worked out what it is. Asked for together, one like that hid all the others, for as
 * long as it took. On its own it holds up nothing, and a number that has not changed is not asked for again.
 */
export function amountQueries({ sdk, account, vault, handles, unlocked, onPermitGone }: AmountsOptions) {
  return handles.map((handle) => {
    const inputs = [{ encryptedValue: handle, contractAddress: vault }];
    return {
      // The SDK's own key, so that what it clears when the account changes includes these.
      queryKey: zamaQueryKeys.decryption.encryptedInputs(inputs, account),
      enabled: unlocked && account !== undefined,
      // A handle stands for one number for good. A new number has a new handle.
      staleTime: Infinity,
      queryFn: ({ signal }: { signal: AbortSignal }): Promise<DecryptResult> =>
        inTurn(async () => {
          signal.throwIfAborted();
          // Without a permit the SDK asks the wallet for one. That is for the person to start, and this is not them.
          if (!(await sdk.permits.hasPermit([vault]))) {
            onPermitGone();
            throw new PermitGone();
          }
          return sdk.decryption.decryptValues(inputs, { signal, timeout: LIMIT_MS });
        }),
      retry: (failures: number, error: Error) =>
        error instanceof NotEntitledError ? failures + 1 < REFUSALS : !(error instanceof PermitGone),
      retryDelay: (failures: number) => Math.min(FIRST_PAUSE_MS * 2 ** failures, LONGEST_PAUSE_MS),
    };
  });
}

/** What the query for an amount has come to so far. */
export interface AmountRead {
  data?: DecryptResult | undefined;
  failureReason: Error | null;
  status: "pending" | "error" | "success";
}

/** The number behind a handle, or why there is none. `read` is its query, or `undefined` while there is no permit. */
export function amountOf(handle: Hex | undefined, read: AmountRead | undefined): Amount {
  if (handle === undefined) return "hidden";
  // Known without asking. Before this a wallet with no balance pressed Show, signed, and was told "not readable by
  // this account" about its own empty balance.
  if (!isLiveHandle(handle)) return 0n;
  if (read === undefined) return "hidden";

  const value = read.data?.[handle];
  if (typeof value === "bigint") return value;
  if (read.failureReason === null) return "reading";
  if (!(read.failureReason instanceof NotEntitledError)) return "waiting";
  // Who may read a number is asked of the chain, and an endpoint that is a block behind says "not you" about one
  // that changed a moment ago. So it is believed once the asking has stopped.
  return read.status === "error" ? "refused" : "reading";
}

/**
 * A handle the contract has never written is 32 zero bytes, and stands for zero.
 *
 * Asking the relayer to decrypt one of those fails rather than returning zero, and on a fresh
 * session every handle is one, so they are never asked for.
 */
export function isLiveHandle(handle: Hex | undefined): handle is Hex {
  return typeof handle === "string" && /^0x[0-9a-fA-F]{64}$/.test(handle) && !/^0x0{64}$/.test(handle);
}

const inTurn = atMost(AT_ONCE);

/** Runs the jobs it is given, at most `limit` of them at once and the others in the order they came. */
export function atMost(limit: number): <T>(job: () => Promise<T>) => Promise<T> {
  const queue: (() => void)[] = [];
  let running = 0;
  return async (job) => {
    if (running < limit) running += 1;
    // Whoever finishes hands over its place, so `running` stays as it is.
    else await new Promise<void>((start) => queue.push(start));
    try {
      return await job();
    } finally {
      const next = queue.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
}
