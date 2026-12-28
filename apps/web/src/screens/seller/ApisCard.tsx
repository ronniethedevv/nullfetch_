import { useState } from "react";
import { CopyButton, HiddenValue } from "../../components/Value.tsx";
import { AmountField } from "../../components/AmountField.tsx";
import { TxState } from "../../components/Tx.tsx";
import { useNow } from "../../hooks/useNow.ts";
import { useSend } from "../../hooks/useSend.ts";
import { amountProblem, formatAmount, parseAmount, shortAddress } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { VAULT_ABI, sessionStatus } from "../../lib/vault.ts";
import { isLinkableEndpoint } from "../../lib/vault.ts";
import { missingFrom, providerLink } from "../../lib/providers.ts";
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
  const change = useSend(() => {
    setEditing(undefined);
    onChanged();
  });
  /** The last listing a button was pressed on, which is where its result belongs. */
  const [changing, setChanging] = useState<{ apiId: bigint; done: string } | undefined>(undefined);
  const [editing, setEditing] = useState<{ apiId: bigint; price: string } | undefined>(undefined);
  const now = useNow();

  function update({ apiId, settler }: Provider, price: bigint, active: boolean, done: string): void {
    setChanging({ apiId, done });
    change.send({
      address: deployment.vault,
      abi: VAULT_ABI,
      functionName: "updateApi",
      args: [apiId, settler, price, active],
    });
  }

  return (
    <section className="card">
      <div className="spread">
        <h2>Your APIs</h2>
        <a className={apis.length === 0 ? "btn primary" : "btn"} href="#/seller/add">
          Add an API
        </a>
      </div>

      {apis.length === 0 ? (
        <p className="dim">
          {readFailed
            ? "Your listings could not be read just now, so this list is unknown rather than empty."
            : reading
              ? "Reading your listings."
              : "No listings yet. Add one and it appears here."}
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
              <li key={api.apiId.toString(10)} className="app-row beside">
                <div>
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
                  <SiteStatus api={api} />
                </div>

                <div>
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

                  <div className="buttons">
                    {api.check === "confirmed" ? (
                      <CopyButton text={providerLink(api.apiId, window.location.origin)} label="Copy your link" />
                    ) : null}
                    <button
                      type="button"
                      className="ghost"
                      disabled={change.state.pending}
                      onClick={() =>
                        update(api, api.pricePerCall, !api.active, api.active ? "Paused" : "Taking new apps again")
                      }
                    >
                      {api.active ? "Pause" : "Take new apps again"}
                    </button>
                    {editing?.apiId === api.apiId ? null : (
                      <button
                        type="button"
                        className="ghost"
                        disabled={change.state.pending}
                        onClick={() =>
                          setEditing({ apiId: api.apiId, price: formatAmount(api.pricePerCall, TOKEN_DECIMALS) })
                        }
                      >
                        Change the price
                      </button>
                    )}
                  </div>
                  {editing?.apiId === api.apiId ? (
                    <PriceForm
                      price={editing.price}
                      current={api.pricePerCall}
                      busy={change.state.pending}
                      onType={(price) => setEditing({ apiId: api.apiId, price })}
                      onSave={(price) => update(api, price, api.active, "Price changed")}
                      onCancel={() => setEditing(undefined)}
                    />
                  ) : null}
                  {changing?.apiId === api.apiId ? (
                    <TxState explorer={deployment.explorer} {...change.state} done={changing.done} />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {apis.some((api) => api.active) ? (
        <p className="dim small">
          Pausing turns new apps away. The ones already approved keep working until they expire.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Whether buyers see this listing, and what to do when they do not.
 *
 * A listing reaches the Providers page once the site it names says it is its own, which a gate started
 * for that listing does by itself, and once it says what it sells and gives an example call.
 */
function SiteStatus({ api }: { api: Provider }): React.ReactElement {
  if (api.check === "confirmed") {
    const missing = missingFrom(api);
    return missing === undefined ? (
      <p className="small">
        Buyers find it <a href={`#/providers?api=${api.apiId}`}>under Providers</a>. Put your link on your own site, so
        that they start from the right one.
      </p>
    ) : (
      <p className="notice warn small">
        Your site confirms this listing, but it is not on the main Providers list, because it has {missing}.{" "}
        <a href="#/seller/gate">Add that</a>
      </p>
    );
  }
  const text = {
    checking: "Asking your site whether this listing is its own.",
    unknown: "Your site has not been asked about this listing yet. Reload the page in a minute.",
    private: "Buyers are warned about this listing, because its address only works on your own machine or network.",
    unanswered: `Buyers are warned about this listing, because ${api.site} does not say it is its own. Start the gate there with NF_API_ID=${api.apiId}.`,
    other: `Buyers cannot approve this listing, because ${api.site} says its listing is ${
      api.names === undefined ? "on another contract" : `#${api.names}`
    }. If this is the one you want, start the gate there with NF_API_ID=${api.apiId}.`,
  }[api.check];
  return <p className={api.check === "checking" ? "small" : "notice warn small"}>{text}</p>;
}

function PriceForm({
  price,
  current,
  busy,
  onType,
  onSave,
  onCancel,
}: {
  price: string;
  current: bigint;
  busy: boolean;
  onType: (price: string) => void;
  onSave: (price: bigint) => void;
  onCancel: () => void;
}): React.ReactElement {
  const next = parseAmount(price, TOKEN_DECIMALS);
  const good = next !== undefined && next !== current && amountProblem(price, TOKEN_DECIMALS) === undefined;
  return (
    <div className="confirm">
      <AmountField label="New price per call in cUSDC" value={price} onChange={onType} />
      <p className="dim small">For apps approved from now on. The ones already approved keep the price they saw.</p>
      <div className="buttons">
        <button type="button" disabled={busy || !good} onClick={() => next !== undefined && onSave(next)}>
          Save the price
        </button>
        <button type="button" className="ghost" disabled={busy} onClick={onCancel}>
          Leave it
        </button>
      </div>
    </div>
  );
}
