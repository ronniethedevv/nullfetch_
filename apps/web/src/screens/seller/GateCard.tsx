import { useState } from "react";
import { CopyButton } from "../../components/Value.tsx";
import { GATE_COMMANDS, gateEnv, originForGate } from "../../lib/seller.ts";
import type { ApiWithId } from "../../hooks/useVaultReads.ts";

/**
 * How a seller actually puts the gate in front of their API.
 *
 * The settings are generated from this seller's own listing, so what is left to fill in is what only
 * they know: where their API listens, what they are selling, and the secrets.
 */
export function GateCard({ apis, rpcUrl }: { apis: ApiWithId[]; rpcUrl: string }): React.ReactElement {
  // The newest to start with, because that is the one whose gate is still to be set up. A newer one starts this again.
  const [apiId, setApiId] = useState<string>(() => apis.at(-1)?.apiId.toString(10) ?? "");
  const chosen = apis.find((api) => api.apiId.toString(10) === apiId);

  if (chosen === undefined) {
    return (
      <section className="card">
        <p>
          The settings for your gate appear here once you have a listing. <a href="#/seller/add">Add an API</a>
        </p>
      </section>
    );
  }

  // Not the endpoint as registered: the gate compares this against the bare origin buyers sign.
  const derived = originForGate(chosen.endpoint);
  const env = gateEnv({
    apiId: chosen.apiId,
    origin: derived.origin,
    upstream: "http://127.0.0.1:3000",
    rpcUrl,
  });

  return (
    <section className="card">
      {apis.length > 1 && (
        <label>
          For which listing
          <select value={apiId} onChange={(event) => setApiId(event.target.value)}>
            {apis.map((api) => (
              <option key={api.apiId.toString(10)} value={api.apiId.toString(10)}>
                #{api.apiId.toString(10)} {api.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {derived.warning !== undefined && <p className="notice warn small">{derived.warning}</p>}
      <div className="halves">
        <div>
          <h2>Settings</h2>
          <pre className="snippet">{env}</pre>
          <CopyButton text={env} label="Copy the settings" />
        </div>
        <div>
          <h2>Run it</h2>
          <pre className="snippet">{GATE_COMMANDS}</pre>
          <CopyButton text={GATE_COMMANDS} label="Copy the commands" />
          <p className="small">
            Customers who already use your API keep the address and the keys they have. Only what <code>NF_ROUTES</code>{" "}
            lists is for sale, and a call that fails is not charged.
          </p>
        </div>
      </div>

      <p className="notice warn">
        Every buyer reaches your API with your one key. If it stores anything for its callers, add{" "}
        <code>NF_IDENTIFY_BUYER=true</code> and have it keep them apart by <code>x-nf-buyer</code>. Otherwise one buyer
        can read what another left there.
      </p>
    </section>
  );
}
