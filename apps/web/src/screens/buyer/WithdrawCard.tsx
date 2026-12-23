import { useEffect } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { TxState } from "../../components/Tx.tsx";
import { CHAIN } from "../../config/rpc.ts";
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
  onWithdrawn,
}: {
  deployment: Deployment;
  onWithdrawn: () => void;
}): React.ReactElement {
  const write = useWriteContract();
  // The wallet returns a hash on broadcast. Until the receipt lands this card must not say the
  // money moved, and a revert has to read as a failure rather than as success.
  const receipt = useWaitForTransactionReceipt({ hash: write.data });
  const mined = receipt.data?.status === "success" ? write.data : undefined;
  useEffect(() => {
    if (mined !== undefined) onWithdrawn();
  }, [mined, onWithdrawn]);
  return (
    <section className="card w6 fill">
      <h2>Withdraw</h2>
      <p className="dim">
        Withdraws your whole free balance. Money set aside for an app is not part of it until that app is revoked or
        expires and its settlement window has passed.
      </p>
      <button
        type="button"
        disabled={write.isPending || receipt.isLoading}
        onClick={() =>
          write.writeContract({
            address: deployment.vault,
            abi: VAULT_ABI,
            functionName: "withdraw",
            chainId: CHAIN.id,
          })
        }
      >
        Withdraw everything
      </button>
      <p className="notice">
        Converting cUSDC back to USDC shows the amount publicly. Someone who watches both the conversion in and the
        conversion out learns what you spent in between. Leaving the balance in cUSDC keeps it private.
      </p>
      <TxState
        explorer={deployment.explorer}
        hash={write.data}
        pending={write.isPending || receipt.isLoading}
        error={write.error ?? receipt.error}
        mined={receipt.data?.status}
        done="Withdrawn"
      />
    </section>
  );
}
