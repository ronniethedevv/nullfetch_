import { BaseError, ContractFunctionRevertedError } from "viem";
import type { Abi, Address, Hex, TransactionReceipt } from "viem";
import { getAccount, getPublicClient, writeContract } from "wagmi/actions";
import type { Config } from "wagmi";
import { CHAIN } from "../config/rpc.ts";

/** One call to a contract, from the connected wallet. */
export interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}

/**
 * How far a call has got.
 *
 * `preparing`  its amounts are being encrypted.
 * `checking`   the chain is being asked whether it would work.
 * `wallet`     the wallet is asking the person.
 * `mining`     it is sent, and `hash` says where to look.
 */
export type SendStep = "preparing" | "checking" | "wallet" | "mining";

export type OnStep = (step: SendStep, hash?: Hex) => void;

/** A reason in words that are already meant for the person. */
export class Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refused";
  }
}

/** A public endpoint is several nodes, and one can be a block or two behind the last thing this page did. */
const SECOND_LOOK_MS = 2_500;
const ASK_AGAIN_MS = 4_000;

/**
 * Sends one call and follows it until it is mined.
 *
 * It resolves only once the call has worked. The chain is asked first, because a wallet shows a call that
 * would fail as one that may fail, takes the fee for it, and says nothing about why.
 */
export async function send(
  config: Config,
  make: Call | (() => Promise<Call>),
  onStep: OnStep = () => undefined,
  { secondLookMs = SECOND_LOOK_MS, askAgainMs = ASK_AGAIN_MS } = {},
): Promise<TransactionReceipt> {
  // The account whose button was pressed. Encrypting takes long enough to switch to another.
  const account = getAccount(config).address;
  if (account === undefined) throw new Refused("Your wallet is not connected.");
  onStep(typeof make === "function" ? "preparing" : "checking");
  const call = typeof make === "function" ? await make() : make;

  onStep("checking");
  if ((await refusal(config, account, call)) !== undefined) {
    await pause(secondLookMs);
    const reason = await refusal(config, account, call);
    if (reason !== undefined) throw new Refused(reason);
  }

  if (getAccount(config).address !== account) {
    throw new Refused("Your wallet switched to another account, so this was not sent.");
  }
  onStep("wallet");
  const hash = await writeContract(config, { ...call, account, chainId: CHAIN.id });
  onStep("mining", hash);
  return mined(config, hash, askAgainMs);
}

/** Why the contract would refuse the call, or `undefined` when it would not, or could not be asked. */
async function refusal(config: Config, account: Address, call: Call): Promise<string | undefined> {
  const client = getPublicClient(config, { chainId: CHAIN.id });
  if (client === undefined) return undefined;
  try {
    await client.simulateContract({ ...call, account });
    return undefined;
  } catch (error) {
    // Anything else is this page failing to reach the chain. The wallet has a connection of its own, and nobody
    // is kept from their money because this one is down.
    const reverted =
      error instanceof BaseError ? error.walk((cause) => cause instanceof ContractFunctionRevertedError) : null;
    if (!(reverted instanceof ContractFunctionRevertedError)) return undefined;
    return describeRefusal(reverted.data?.errorName);
  }
}

/** The vault's own reasons for saying no, in words. The names are the contract's errors. */
export function describeRefusal(name: string | undefined): string {
  const reason = name === undefined ? undefined : REASONS[name];
  return `${reason ?? `The contract would refuse this${name === undefined ? "" : ` (${name})`}.`} Nothing was sent.`;
}

const REASONS: Partial<Record<string, string>> = {
  ApiInactive: "The seller has paused this listing, so it takes no new apps.",
  KeyInUse: "That address already has an open app at this API. Revoke that one first, or use another address.",
  TooManySessions: "You have as many open apps at this API as one buyer may have. Return one to your balance first.",
  ZeroAddress: "That address is all zeros, which nobody holds.",
  AlreadyRevoked: "This app is already revoked. The page catches up in a moment.",
  SessionAlreadyClosed: "This app is already returned to your balance. The page catches up in a moment.",
  StillSettleable: "The seller still has time to settle this app. Try again once that has passed.",
  NothingToWithdraw: "There is nothing to withdraw. This account has never held a balance here.",
  NothingToRefund: "You have earned nothing yet, so there is nothing to give back from.",
  NotBuyer: "Another wallet approved this app, and only that one can do this.",
  NotApiOwner: "Another wallet registered this listing, and only that one can do this.",
};

/** Waits for as long as it takes. Giving up would leave a call that did go through with nobody watching it. */
async function mined(config: Config, hash: Hex, askAgainMs: number): Promise<TransactionReceipt> {
  for (;;) {
    let replaced = false;
    let receipt: TransactionReceipt;
    try {
      const client = getPublicClient(config, { chainId: CHAIN.id });
      if (client === undefined) throw new Error("no client");
      receipt = await client.waitForTransactionReceipt({
        hash,
        timeout: 0,
        // A higher fee for the same call is the same call. Anything else in its place is not.
        onReplaced: ({ reason }) => (replaced = reason !== "repriced"),
      });
    } catch {
      await pause(askAgainMs);
      continue;
    }
    if (replaced) throw new Refused("You cancelled that in your wallet after it was sent, so nothing changed.");
    if (receipt.status === "reverted") throw new Refused("It was mined but refused, so nothing changed.");
    return receipt;
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
