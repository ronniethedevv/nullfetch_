import { useState } from "react";
import { SlowLink } from "../../components/SlowLink.tsx";
import { routingStore } from "../../config/routing.ts";
import { useRouting } from "../../hooks/useRouting.ts";
import type { RoutingSnapshot } from "../../lib/routing.ts";

/** Seconds to one decimal. Routed times are seconds, and milliseconds would be false precision. */
function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function StatusPill({ state }: { state: RoutingSnapshot["state"] }) {
  if (state === "ready") return <span className="pill ok">Tunnel ready</span>;
  if (state === "connecting") return <span className="pill warn">Connecting</span>;
  if (state === "failed") return <span className="pill err">Tunnel failed</span>;
  return <span className="pill">Off</span>;
}

/**
 * The private routing switch.
 *
 * Off by default, and not remembered between visits: a page that opened a mixnet tunnel on load
 * because of a setting chosen once would be making a network decision on someone's behalf.
 */
export function RoutingCard() {
  const routing = useRouting();
  const on = routing.state !== "off";
  const [slowLink, setSlowLink] = useState(false);

  return (
    <section className="card">
      <div className="spread">
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={on}
            disabled={!routingStore.routable}
            onChange={() => (on ? routingStore.disable() : routingStore.enable(slowLink))}
          />
          <span>Send this app's chain reads through the Nym mixnet</span>
        </label>
        <StatusPill state={routing.state} />
      </div>

      <p>
        It is slower, and the first connection takes several seconds. Transactions you approve in your wallet and calls
        to Zama's relayer are not routed. <a href="#/privacy/network">What the network sees</a>
      </p>

      {routingStore.routable ? (
        <SlowLink checked={slowLink} disabled={routing.tunnelMade} onChange={setSlowLink} />
      ) : null}
      {routing.tunnelMade ? (
        <p className="dim small">To change that, reload the page and set it before you turn private routing on.</p>
      ) : null}

      {!routingStore.routable ? (
        <p className="dim small">
          This build reads from {routingStore.host}, which cannot be routed. Nym's exit policy accepts HTTPS on port
          443, so a local or plain-HTTP endpoint has nowhere to come out.
        </p>
      ) : null}

      {routing.state === "connecting" ? (
        <p className="dim small">
          Downloading Nym's client and building a route. Reads wait for the tunnel, so the app may sit still for a few
          seconds.
        </p>
      ) : null}

      {routing.state === "ready" ? (
        <p className="dim small">
          {routing.setupMs === undefined ? "Tunnel up." : `Tunnel up in ${seconds(routing.setupMs)}.`}{" "}
          {routing.routedReads === 0
            ? "No reads have gone through it yet."
            : `${routing.routedReads} ${routing.routedReads === 1 ? "read has" : "reads have"} gone through it` +
              (routing.medianMs === undefined ? "." : `, the middle one taking ${seconds(routing.medianMs)}.`)}
        </p>
      ) : null}

      {routing.state === "failed" ? (
        <div className="notice err">
          <p>{routing.reason}</p>
          <p>
            Nothing falls back to a direct connection. While this switch is on and the tunnel is down, figures already
            on screen stay as they are, and nothing new loads.
          </p>
          {routingStore.routable ? (
            <button type="button" onClick={() => routingStore.retry()}>
              Retry the tunnel
            </button>
          ) : null}
        </div>
      ) : null}

      {routing.refused.length > 0 ? (
        <div className="notice err">
          <p>
            {routing.refused.length} direct {routing.refused.length === 1 ? "request" : "requests"} to{" "}
            {routingStore.host} {routing.refused.length === 1 ? "was" : "were"} refused. Nothing was sent. Something on
            this page tried to reach the chain around the tunnel.
          </p>
        </div>
      ) : null}
    </section>
  );
}
