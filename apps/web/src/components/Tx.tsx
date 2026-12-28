import { explorerTx } from "../lib/format.ts";
import { Refused } from "../lib/send.ts";
import { FREE_TEST_BNB, Out } from "./TestBnb.tsx";

/**
 * The result of a transaction.
 *
 * Every transaction in this app ends with a link to the explorer, which is the UI spec's rule and
 * the only way a buyer can check for themselves that what the screen says happened did happen.
 */
export interface TxStateProps {
  explorer: string;
  /** A wallet returns this once the transaction is sent, which is not yet success. */
  hash?: string | undefined;
  /** It is under way, and `hash` says whether the wallet has sent it. */
  pending: boolean;
  error?: Error | null | undefined;
  /** The chain has confirmed that it worked. */
  mined?: boolean;
  /** What it was, in plain words, for the success line. */
  done?: string;
  /** What to say while it is under way, when that is more than a wallet and a block. */
  waiting?: string;
}

export function TxState({
  explorer,
  hash,
  pending,
  error,
  done,
  mined,
  waiting,
}: TxStateProps): React.ReactElement | null {
  const link =
    hash === undefined ? null : (
      <a href={explorerTx(explorer, hash)} target="_blank" rel="noreferrer noopener">
        View the transaction
      </a>
    );
  if (error != null) {
    return (
      <p className="notice err" role="alert">
        {plainError(error)} {isShortOfGas(error) ? <Out href={FREE_TEST_BNB}>Where to get it</Out> : null} {link}
      </p>
    );
  }
  if (pending) {
    const text = hash === undefined ? "Waiting for your wallet." : "Sent, waiting for it to be mined.";
    return (
      <p className="dim" role="status">
        {hash === undefined ? (waiting ?? text) : text} {link}
      </p>
    );
  }
  if (mined !== true) return null;
  return (
    <p className="notice ok" role="status">
      {done ?? "Done"}. {link}
    </p>
  );
}

function isShortOfGas({ message }: Error): boolean {
  return /insufficient funds|gas \* price \+ value/i.test(message);
}

/**
 * A wallet or node error in words a person can act on.
 *
 * Never a stack trace, and never the raw revert blob: the spec asks for plain language and a next
 * step. Anything unrecognised falls back to the first line of the message, which is short enough
 * to read and still tells a developer where to look.
 */
export function plainError(error: Error): string {
  const message = error.message;
  if (/user rejected|denied transaction|rejected the request/i.test(message)) {
    return "You turned the request down in your wallet, so it was not sent.";
  }
  // Said by this app or the contract, in words chosen for it.
  if (error instanceof Refused) return message;
  if (isShortOfGas(error)) {
    return "That account does not have enough test BNB for the network's fee, so nothing was sent. BNB Chain gives it away.";
  }
  if (
    /chain.*mismatch|wrong network|unsupported chain|does not match the target chain|to be on the same chain/i.test(
      message,
    )
  ) {
    return "Your wallet is on the wrong network. Switch it to BSC Testnet and try again. Nothing was sent.";
  }
  // The wallet was asked for its account again before this is said. See `lib/ask-again.ts`.
  if (/has not been authorized by the user/i.test(message)) {
    return "Your wallet has not given this page its account. Disconnect, connect again and allow it. Nothing was sent.";
  }
  if (/insufficient erc-20 balance/i.test(message)) {
    return "You do not hold that much test USDC. Mint more first, or enter less. Nothing was sent.";
  }
  if (/rate limit|429|too many requests/i.test(message)) {
    return "The RPC endpoint is rate limiting. Wait a moment and try again.";
  }
  // The ways a deposit can stop inside the SDK, before a wallet is asked to send anything.
  if (/insufficient confidential balance/i.test(message)) {
    return "Your wallet does not hold that much cUSDC. Convert more first, or enter less. Nothing was sent.";
  }
  // Checking the balance waits for the relayer, which gives up after a minute and a half.
  if (/not ready for decryption|readiness_check_timed_out/i.test(message)) {
    return "Zama's network has not made your cUSDC balance readable yet. That can take a while after it changes. Try again in a few minutes. Nothing was sent.";
  }
  if (/balance validation failed/i.test(message)) {
    return "Your cUSDC balance could not be read. Wait a few seconds and try again. Nothing was sent.";
  }
  if (/encryption failed/i.test(message)) {
    return "The amount could not be encrypted. Reload the page and try again. Nothing was sent.";
  }
  // The relayer's address is in the first of these, and the RPC endpoint's in some of the others.
  if (/^Fetch https?:.* failed|failed to fetch|http request failed|networkerror|timed? ?out/i.test(message)) {
    return "The network this needs could not be reached. Wait a minute and try again.";
  }
  const [first = "Something went wrong."] = message.split("\n");
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
}
