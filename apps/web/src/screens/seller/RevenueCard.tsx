import { useEffect } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import type { Hex } from "viem";
import { TxState } from "../../components/Tx.tsx";
import { EncryptedAmount } from "../../components/Value.tsx";
import { CHAIN } from "../../config/rpc.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { VAULT_ABI } from "../../lib/vault.ts";
import type { Reveal } from "../../hooks/useReveal.ts";
import type { Deployment } from "../../lib/deployment.ts";

/**
 * What the seller has earned, which is the one number only they can read.
 *
 * It is a single encrypted total across every API this seller owns, because the contract keeps it
 * per address rather than per API. The card says so: a per-listing figure would be an invention, and
 * inventing a number on a money screen is the one thing not to do here.
 */
export function RevenueCard({
  deployment,
  handle,
  reveal,
  onWithdrawn,
}: {
  deployment: Deployment;
  handle: Hex | undefined;
  reveal: Reveal;
  onWithdrawn: () => void;
}): React.ReactElement {
  const write = useWriteContract();
  // The wallet returns a hash on broadcast. Until the receipt lands this card must not say the
  // money moved.
  const receipt = useWaitForTransactionReceipt({ hash: write.data });
  const mined = receipt.data?.status === "success" ? write.data : undefined;
  useEffect(() => {
    if (mined !== undefined) onWithdrawn();
  }, [mined, onWithdrawn]);
  const value = handle === undefined ? undefined : reveal.values[handle];

  return (
    <section className="card split lead-card">
      <div>
        <h2>Revenue, across all your APIs</h2>
        <p className="figure">
          <EncryptedAmount
            value={value}
            decimals={TOKEN_DECIMALS}
            unreadable={reveal.unlocked && handle !== undefined}
            loading={reveal.loading}
          />{" "}
          <span className="unit">cUSDC</span>
        </p>
        <p className="dim small">
          Only you can read this. The contract keeps one total per seller, not one per listing.
        </p>
      </div>

      {/*
        Withdrawing never waits on a permit. Reading the figure and taking the money out are
        separate things: `withdrawRevenue` takes no argument and the contract checks nothing about
        decryption, so a seller whose wallet cannot sign a permit, or whose relayer is down, can
        still empty their balance. Hiding this button behind Show would have made a signature from
        a third-party service a precondition for getting paid.
      */}
      <div className="split-side">
        <div className="buttons">
          {!reveal.unlocked && (
            <button type="button" onClick={reveal.unlock} disabled={reveal.busy || handle === undefined}>
              {reveal.busy ? "Check your wallet" : "Show"}
            </button>
          )}
          <button
            type="button"
            className="ghost"
            disabled={write.isPending || receipt.isLoading}
            onClick={() =>
              write.writeContract({
                address: deployment.vault,
                abi: VAULT_ABI,
                functionName: "withdrawRevenue",
                chainId: CHAIN.id,
              })
            }
          >
            Withdraw revenue
          </button>
        </div>
        {!reveal.unlocked && (
          <p className="dim small">
            One signature unlocks your numbers for 24 hours. It approves nothing and spends nothing.
          </p>
        )}
      </div>

      <TxState
        explorer={deployment.explorer}
        hash={write.data}
        pending={write.isPending || receipt.isLoading}
        error={write.error ?? receipt.error}
        mined={receipt.data?.status}
        done="Revenue withdrawn"
      />
    </section>
  );
}
