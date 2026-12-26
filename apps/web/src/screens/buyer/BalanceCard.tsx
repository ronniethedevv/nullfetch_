import { RevealNotice } from "../../components/RevealNotice.tsx";
import { EncryptedAmount } from "../../components/Value.tsx";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import type { Reveal } from "../../hooks/useReveal.ts";
import type { Hex } from "viem";

/**
 * The buyer's free balance: what is in the vault and not set aside for any app.
 *
 * Hidden until the buyer presses Show, which is the only thing on this screen that asks the wallet
 * for a signature. One signature unlocks their numbers for 24 hours, because the provider sets the
 * permit TTL to one day; the copy says 24 hours, so the TTL has to stay at one day for it to be
 * true.
 */
export function BalanceCard({
  handle,
  reveal,
  onMoneyPage,
}: {
  handle: Hex | undefined;
  reveal: Reveal;
  onMoneyPage: boolean;
}): React.ReactElement {
  return (
    <section className="card split lead-card">
      <div>
        <h2>Your balance</h2>
        <p className="figure">
          <EncryptedAmount amount={reveal.read(handle)} decimals={TOKEN_DECIMALS} /> <span className="unit">cUSDC</span>
        </p>
        {reveal.unlocked ? null : (
          <p className="dim small">
            Only you can read it. One signature shows your numbers for 24 hours, and spends nothing.
          </p>
        )}
      </div>
      <div className="buttons">
        {reveal.unlocked ? null : (
          <button type="button" onClick={reveal.unlock} disabled={reveal.busy || handle === undefined}>
            {reveal.busy ? "Check your wallet" : "Show"}
          </button>
        )}
        {onMoneyPage ? null : (
          <a className="btn" href="#/buyer/money">
            Add or withdraw
          </a>
        )}
      </div>
      <RevealNotice reveal={reveal} />
    </section>
  );
}
