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
  const [apiId, setApiId] = useState<string>(() => apis[0]?.apiId.toString(10) ?? "");
  const chosen = apis.find((api) => api.apiId.toString(10) === apiId) ?? apis[0];

  if (chosen === undefined) {
    return (
      <section className="card">
        <h2>Add the gate</h2>
        <p className="dim">Register an API first, and the settings for it appear here.</p>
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
      <h2>Add the gate</h2>
      <p className="dim">
        The gate is a reverse proxy that runs next to your API, whatever that is written in. It verifies the signature
        on every request, meters the call and forwards it to the same path on your API. Your code does not change, and
        customers who already use your API keep the address and the keys they have.
      </p>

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
          <h3>Settings</h3>
          <pre className="snippet">{env}</pre>
          <CopyButton text={env} label="Copy the settings" />
        </div>
        <div>
          <h3>Run it</h3>
          <pre className="snippet">{GATE_COMMANDS}</pre>
          <CopyButton text={GATE_COMMANDS} label="Copy the commands" />
        </div>
      </div>

      <p className="notice">
        Only what <code>NF_ROUTES</code> lists is for sale. Anything else is refused before it reaches your API. A call
        costs the listing&apos;s price, or a multiple of it: <code>POST /v1/search x5</code> costs five times as much.
        Buyers can see the list at <code>/nf/info</code>, and do not pay for a call that fails.
      </p>
      <p className="notice warn">
        Every buyer reaches your API with your one key. If it stores anything for its callers, add{" "}
        <code>NF_IDENTIFY_BUYER=true</code> and have it keep them apart by <code>x-nf-buyer</code>. Otherwise one buyer
        can read what another left there.
      </p>
      <p className="notice">
        Set <code>NF_PUBLIC_ORIGIN</code> to the origin buyers reach, byte for byte. It is part of what they sign, so a
        mismatch rejects every request with a 401.
      </p>
    </section>
  );
}
