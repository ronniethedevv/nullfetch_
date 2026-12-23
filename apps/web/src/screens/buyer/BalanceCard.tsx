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
export function BalanceCard({ handle, reveal }: { handle: Hex | undefined; reveal: Reveal }): React.ReactElement {
  const value = handle === undefined ? undefined : reveal.values[handle];
  return (
    <section className="card split lead-card">
      <div>
        <h2>Your balance</h2>
        <p className="figure">
          <EncryptedAmount
            value={value}
            decimals={TOKEN_DECIMALS}
            unreadable={reveal.unlocked && handle !== undefined}
            loading={reveal.loading}
          />{" "}
          <span className="unit">cUSDC</span>
        </p>
        <p className="dim small">Visible only to you.</p>
      </div>
      {!reveal.unlocked && (
        <div className="split-side">
          <button type="button" onClick={reveal.unlock} disabled={reveal.busy || handle === undefined}>
            {reveal.busy ? "Check your wallet" : "Show"}
          </button>
          <p className="dim small">
            One signature unlocks your numbers for 24 hours. It approves nothing and spends nothing.
          </p>
        </div>
      )}
      {reveal.error !== null && <p className="notice err">{reveal.error.message.split("\n")[0]}</p>}
    </section>
  );
}
