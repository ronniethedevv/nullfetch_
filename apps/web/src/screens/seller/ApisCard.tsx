import { useEffect } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { EncryptedAmount, HiddenValue } from "../../components/Value.tsx";
import { TxState } from "../../components/Tx.tsx";
import { formatAmount, shortAddress } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { CHAIN } from "../../config/rpc.ts";
import { VAULT_ABI, sessionStatus } from "../../lib/vault.ts";
import { isLinkableEndpoint } from "../../lib/vault.ts";
import type { ApiWithId, SessionWithId } from "../../hooks/useVaultReads.ts";
import type { Reveal } from "../../hooks/useReveal.ts";
import type { Deployment } from "../../lib/deployment.ts";
import type { Hex } from "viem";

/**
 * The seller's own listings, and the one number only they can read.
 *
 * Revenue is a single encrypted total across every API this seller owns, because the contract
 * keeps it per address rather than per API. The card says so: a per-listing figure would be an
 * invention, and inventing a number on a money screen is the one thing not to do here.
 *
 * The open-session count is public and deliberately so. It is derived from the session list, not
 * from `liveSessionCount`, which the contract keeps per buyer per API rather than as a total.
 */
export function ApisCard({
  deployment,
  apis,
  sessions,
  grace,
  revenueHandle,
  reveal,
  onChanged,
  readFailed,
}: {
  deployment: Deployment;
  apis: ApiWithId[];
  sessions: SessionWithId[];
  grace: bigint | undefined;
  revenueHandle: Hex | undefined;
  reveal: Reveal;
  onChanged: () => void;
  /** The read failed, so an empty list means nothing. */
  readFailed: boolean;
}): React.ReactElement {
  const write = useWriteContract();
  // The wallet returns a hash on broadcast, so neither the success line nor the refetch may hang
  // off the send. A refetch at that moment re-reads pre-transaction state, which left "Done" next
  // to a row that still said the session was live.
  const receipt = useWaitForTransactionReceipt({ hash: write.data });
  const settled = receipt.data?.status === "success" ? write.data : undefined;
  useEffect(() => {
    if (settled !== undefined) {
      onChanged();
    }
  }, [settled, onChanged]);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const revenue = revenueHandle === undefined ? undefined : reveal.values[revenueHandle];

  return (
    <section className="card">
      <h2>Your APIs</h2>

      <div className="revenue">
        <p className="label">Revenue, across all your APIs</p>
        <p className="figure">
          <EncryptedAmount
            value={revenue}
            decimals={TOKEN_DECIMALS}
            unreadable={reveal.unlocked && revenueHandle !== undefined}
            loading={reveal.loading}
          />{" "}
          <span className="unit">cUSDC</span>
        </p>
        <p className="dim small">
          Only you can read this. The contract keeps one total per seller, not one per listing.
        </p>
        {/*
          Withdrawing never waits on a permit. Reading the figure and taking the money out are
          separate things: `withdrawRevenue` takes no argument and the contract checks nothing about
          decryption, so a seller whose wallet cannot sign a permit, or whose relayer is down, can
          still empty their balance. Hiding this button behind Show would have made a signature from
          a third-party service a precondition for getting paid.
        */}
        <div className="buttons">
          {!reveal.unlocked && (
            <button type="button" onClick={reveal.unlock} disabled={reveal.busy || revenueHandle === undefined}>
              {reveal.busy ? "Check your wallet" : "Show"}
            </button>
          )}
          <button
            type="button"
            className={reveal.unlocked ? undefined : "ghost"}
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
      </div>

      {apis.length === 0 ? (
        <p className="dim">
          {readFailed
            ? "Your listings could not be read just now, so this list is unknown rather than empty."
            : "No listings yet. Register one below and it appears here."}
        </p>
      ) : (
        <ul className="app-rows">
          {apis.map((api) => {
            const live = sessions.filter(
              (session) =>
                session.apiId === api.apiId &&
                grace !== undefined &&
                sessionStatus(session, now, grace).kind === "live",
            ).length;

            return (
              <li key={api.apiId.toString(10)} className="app-row">
                <div className="row-head">
                  <strong>{api.name}</strong>
                  <span className={api.active ? "pill ok" : "pill warn"}>{api.active ? "Active" : "Paused"}</span>
                </div>
                <p className="dim small">
                  #{api.apiId.toString(10)}.{" "}
                  {isLinkableEndpoint(api.endpoint) ? (
                    <a href={api.endpoint} target="_blank" rel="noreferrer noopener">
                      {api.endpoint}
                    </a>
                  ) : (
                    <span>{api.endpoint}</span>
                  )}
                </p>

                <dl className="figures">
                  <div>
                    <dt>Price per call</dt>
                    <dd>{formatAmount(api.pricePerCall, TOKEN_DECIMALS)} cUSDC</dd>
                  </div>
                  <div>
                    <dt>Open sessions</dt>
                    <dd>{grace === undefined ? <HiddenValue label="still loading" /> : live}</dd>
                  </div>
                  <div>
                    <dt>Settler</dt>
                    <dd className="small">{shortAddress(api.settler)}</dd>
                  </div>
                </dl>

                <button
                  type="button"
                  className="ghost"
                  disabled={write.isPending || receipt.isLoading}
                  onClick={() =>
                    write.writeContract({
                      address: deployment.vault,
                      abi: VAULT_ABI,
                      functionName: "updateApi",
                      args: [api.apiId, api.settler, api.pricePerCall, !api.active],
                      chainId: CHAIN.id,
                    })
                  }
                >
                  {api.active ? "Pause new sessions" : "Accept new sessions"}
                </button>
                {api.active && (
                  <p className="dim small">
                    Pausing stops new sessions. Sessions already open keep working until they expire, and you keep
                    settling them.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <TxState
        explorer={deployment.explorer}
        hash={write.data}
        pending={write.isPending || receipt.isLoading}
        error={write.error ?? receipt.error}
        mined={receipt.data?.status}
        done="Done"
      />
    </section>
  );
}
