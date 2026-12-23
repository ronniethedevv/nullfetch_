import { useState } from "react";
import { CopyButton } from "../../components/Value.tsx";
import { gateEnv, gateSnippet, originForGate } from "../../lib/seller.ts";
import type { ApiWithId } from "../../hooks/useVaultReads.ts";
import type { Deployment } from "../../lib/deployment.ts";

/**
 * How a seller actually puts the gate in front of their API.
 *
 * Both blocks are generated from this seller's own listing, so there is nothing to edit by hand
 * except the upstream. Every variable name is one `apps/demo-rpc/src/config.ts` really reads: a
 * snippet that names a variable the code ignores wastes more of a seller's time than no snippet.
 */
export function GateCard({
  deployment,
  apis,
  rpcUrl,
}: {
  deployment: Deployment;
  apis: ApiWithId[];
  rpcUrl: string;
}): React.ReactElement {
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
  const snippet = gateSnippet({
    chainId: deployment.chainId,
    vault: deployment.vault,
    apiId: chosen.apiId,
    origin: derived.origin,
  });

  return (
    <section className="card">
      <h2>Add the gate</h2>
      <p className="dim">
        The gate is a reverse proxy. It verifies the signature on every request, meters the call and forwards it to your
        API unchanged. Your API keeps its own code, and it never holds a key for anyone.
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
          <h3>In a server you already run</h3>
          <pre className="snippet">{snippet}</pre>
          <CopyButton text={snippet} label="Copy the snippet" />
        </div>
      </div>

      <p className="notice">
        Set <code>NF_PUBLIC_ORIGIN</code> to the origin buyers reach, byte for byte. It is part of what they sign, so a
        mismatch rejects every request with a 401.
      </p>
    </section>
  );
}
