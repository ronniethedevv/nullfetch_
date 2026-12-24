import { explorerTx } from "../lib/format.ts";

/**
 * The result of a transaction.
 *
 * Every transaction in this app ends with a link to the explorer, which is the UI spec's rule and
 * the only way a buyer can check for themselves that what the screen says happened did happen.
 */
export interface TxStateProps {
  explorer: string;
  // `| undefined` is explicit because the project builds with `exactOptionalPropertyTypes`: an
  // optional property there is "absent", not "present and undefined", and every caller here passes
  // a hash that is undefined until the wallet returns one.
  hash?: string | undefined;
  pending?: boolean | undefined;
  error?: Error | null | undefined;
  /** What the transaction was, in plain words, for the success line. */
  done?: string | undefined;
  /**
   * Whether the chain has confirmed it.
   *
   * A wallet returns a hash on broadcast, not on mine, so a hash alone is not success. Until a
   * receipt says otherwise this component says the transaction was sent, which is all that is
   * known. `"reverted"` is shown as a failure: the transaction exists on chain and did nothing.
   */
  mined?: "success" | "reverted" | undefined;
  /** What to say while it is under way, when that is more than a wallet and a block. */
  waiting?: string | undefined;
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
  if (error != null) {
    return <p className="notice err">{plainError(error)}</p>;
  }
  if (pending === true) {
    return <p className="dim">{waiting ?? "Waiting for your wallet, then for the transaction to be mined."}</p>;
  }
  if (hash === undefined) return null;
  const link = (
    <a href={explorerTx(explorer, hash)} target="_blank" rel="noreferrer noopener">
      View the transaction
    </a>
  );
  if (mined === "reverted") {
    return <p className="notice err">The transaction was mined but reverted, so nothing changed. {link}</p>;
  }
  if (mined === undefined) {
    return <p className="dim">Sent, waiting for it to be mined. {link}</p>;
  }
  return (
    <p className="notice ok">
      {done ?? "Done"}. {link}
    </p>
  );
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
    return "You turned the request down in your wallet. Nothing was sent.";
  }
  if (/insufficient funds/i.test(message)) {
    return "That account does not have enough tBNB for gas. The BNB testnet faucet tops it up.";
  }
  if (/chain.*mismatch|wrong network|unsupported chain/i.test(message)) {
    return "Your wallet is on the wrong network. Switch to BSC Testnet.";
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
  const [first = "Something went wrong."] = message.split("\n");
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
}
