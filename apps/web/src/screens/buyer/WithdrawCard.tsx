import { TxState } from "../../components/Tx.tsx";
import { useSend } from "../../hooks/useSend.ts";
import { VAULT_ABI } from "../../lib/vault.ts";
import type { Deployment } from "../../lib/deployment.ts";

/**
 * Taking the free balance back out.
 *
 * Withdrawing moves cUSDC, which is still encrypted, so the withdrawal itself reveals nothing.
 * The note is about the step after: converting cUSDC back to USDC is a public amount, and anyone
 * who sees both the conversion in and the conversion out learns the difference, which is what was
 * spent in between. That is a real limitation of this design and the screen says so rather than
 * leaving a buyer to find out from a block explorer.
 */
export function WithdrawCard({
  deployment,
  empty,
  onWithdrawn,
}: {
  deployment: Deployment;
  /** The balance has been read and is zero. */
  empty: boolean;
  onWithdrawn: () => void;
}): React.ReactElement {
  const withdrawal = useSend(onWithdrawn);
  return (
    <section className="card split">
      <div>
        <h2>Withdraw</h2>
        <p>
          Takes out everything that is not set aside for an app. What is set aside comes back once its app has ended and
          the seller has had time to settle.
        </p>
        {empty ? <p className="dim small">Your balance is 0 now, so there is nothing to withdraw.</p> : null}
      </div>
      <button
        type="button"
        disabled={withdrawal.state.pending}
        onClick={() => withdrawal.send({ address: deployment.vault, abi: VAULT_ABI, functionName: "withdraw" })}
      >
        Withdraw everything
      </button>
      <p className="notice">
        Converting cUSDC back to USDC shows the amount publicly. Someone who saw both conversions, in and out, learns
        what you spent in between.
      </p>
      <TxState explorer={deployment.explorer} {...withdrawal.state} done="Withdrawn" />
    </section>
  );
}
