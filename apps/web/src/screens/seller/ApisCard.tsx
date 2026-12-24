import { useEffect } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { CopyButton, HiddenValue } from "../../components/Value.tsx";
import { TxState } from "../../components/Tx.tsx";
import { formatAmount, shortAddress } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { CHAIN } from "../../config/rpc.ts";
import { VAULT_ABI, sessionStatus } from "../../lib/vault.ts";
import { isLinkableEndpoint } from "../../lib/vault.ts";
import { providerLink } from "../../lib/providers.ts";
import type { Provider } from "../../lib/providers.ts";
import type { SessionWithId } from "../../hooks/useVaultReads.ts";
import type { Deployment } from "../../lib/deployment.ts";

/**
 * The seller's own listings.
 *
 * The open-session count is public and deliberately so. It is derived from the session list, not
 * from `liveSessionCount`, which the contract keeps per buyer per API rather than as a total.
 */
export function ApisCard({
  deployment,
  apis,
  sessions,
  grace,
  onChanged,
  reading,
  readFailed,
}: {
  deployment: Deployment;
  apis: Provider[];
  sessions: SessionWithId[];
  grace: bigint | undefined;
  onChanged: () => void;
  /** The first read is not back, so an empty list means nothing. */
  reading: boolean;
  /** The read failed, and an empty list means nothing either. */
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

  return (
    <section className="card w7">
      <h2>Your APIs</h2>

      {apis.length === 0 ? (
        <p className="dim">
          {readFailed
            ? "Your listings could not be read just now, so this list is unknown rather than empty."
            : reading
              ? "Reading your listings."
              : "No listings yet. Register one and it appears here."}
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
                  <h3>{api.name}</h3>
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
                    <dd>
                      {formatAmount(api.pricePerCall, TOKEN_DECIMALS)} <span className="unit">cUSDC</span>
                    </dd>
                  </div>
                  <div>
                    <dt>Open sessions</dt>
                    <dd>{grace === undefined ? <HiddenValue label="still loading" /> : live}</dd>
                  </div>
                  <div>
                    <dt>Settler</dt>
                    <dd className="small mono">{shortAddress(api.settler)}</dd>
                  </div>
                </dl>

                <SiteStatus api={api} />
                <div className="buttons">
                  {api.check === "confirmed" ? (
                    <CopyButton text={providerLink(api.apiId, window.location.origin)} label="Copy your link" />
                  ) : null}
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
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {apis.some((api) => api.active) ? (
        <p className="dim small">
          Pausing stops new sessions. Sessions already open keep working until they expire, and you keep settling them.
        </p>
      ) : null}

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

/**
 * Whether buyers see this listing, and what to do when they do not.
 *
 * A listing reaches the Providers page once the site it names says it is its own, which a gate started
 * for that listing does by itself.
 */
function SiteStatus({ api }: { api: Provider }): React.ReactElement {
  const text = {
    confirmed: `${api.site} says this listing is its own, so buyers find it under Providers. Put your link on your site, so that they start from the right one.`,
    checking: "Asking your site whether this listing is its own.",
    unknown: "Your site has not been asked about this listing yet. Reload the page in a minute.",
    private: "Buyers are warned about this listing, because its address only works on your own machine or network.",
    unanswered: `Buyers are warned about this listing, because ${api.site} does not say it is its own. Start the gate there with NF_API_ID=${api.apiId}.`,
    other: `Buyers cannot approve this listing, because ${api.site} says its listing is ${
      api.names === undefined ? "on another contract" : `#${api.names}`
    }. If this is the one you want, start the gate there with NF_API_ID=${api.apiId}.`,
  }[api.check];
  const quiet = api.check === "confirmed" || api.check === "checking";
  return <p className={quiet ? "small" : "notice warn small"}>{text}</p>;
}
