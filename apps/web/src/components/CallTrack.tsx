import { useState } from "react";
import type { CSSProperties } from "react";
import { useTabs } from "../hooks/useTabs.ts";

const STOPS = ["App signs", "Gate checks", "API answers", "Chain settles"] as const;

/** What the seller's gate sees as the source of a call. The route changes this and nothing else. */
const SOURCE = {
  nym: "A Nym exit gateway, not your address",
  direct: "Your app's own network address",
} as const;

/**
 * One paid call, from signature to settlement.
 *
 * The limits quoted here are the code's own: `MAX_REQUEST_AGE_SECONDS` in the client is what makes a
 * signature good for a minute, the fields listed are the ones in `NF_REQUEST_TYPES` and its domain,
 * and `MAX_BATCH` in the vault is the 12. A test reads all three.
 */
export function CallTrack(): React.ReactElement {
  const { at, tab, panel } = useTabs(STOPS.length);
  const [route, setRoute] = useState<keyof typeof SOURCE>("nym");
  const stage = (index: number) => ({
    ...panel(index),
    className: index === at ? "on" : index < at ? "past" : undefined,
  });

  return (
    <div>
      <div className="call-top">
        <p>
          Choose how the call travels, then step through it. The route changes one line: the address the seller sees.
        </p>
        <div className="seg" role="group" aria-label="Route">
          <button type="button" aria-pressed={route === "nym"} onClick={() => setRoute("nym")}>
            Through Nym
          </button>
          <button type="button" aria-pressed={route === "direct"} onClick={() => setRoute("direct")}>
            Direct
          </button>
        </div>
      </div>

      <div className="track" style={{ "--at": at } as CSSProperties}>
        <span className="track-fill" aria-hidden="true" />
        <span className="track-dot" aria-hidden="true" />
        <div className="track-stops" role="tablist" aria-label="Stages of a call">
          {STOPS.map((stop, index) => (
            <button key={stop} {...tab(index)} className={index < at ? "past" : undefined}>
              <b className="idx">{`0${index + 1}`}</b>
              {stop}
            </button>
          ))}
        </div>
      </div>

      <div className="stage">
        <div {...stage(0)}>
          <p>
            The session key signs this exact request. A signature is good for one request, at one hostname, for up to a
            minute.
          </p>
          <dl className="facts glass">
            <div>
              <dt>Request</dt>
              <dd className="mono">POST /rpc</dd>
            </div>
            <div>
              <dt>Session</dt>
              <dd className="num">2</dd>
            </div>
            <div>
              <dt>Signed over</dt>
              <dd>Origin, chain, vault, session, method, path, content type, body, timestamp and nonce</dd>
            </div>
          </dl>
          <p className="toast">
            <b>No API key</b>The app holds none to leak
          </p>
        </div>

        <div {...stage(1)}>
          <p>The seller&apos;s gate verifies before it forwards. It holds no key of yours.</p>
          <dl className="facts glass">
            <div>
              <dt>Signature</dt>
              <dd>Matches the session key</dd>
            </div>
            <div>
              <dt>Session</dt>
              <dd>Live, with budget left</dd>
            </div>
            <div>
              <dt>Came from</dt>
              <dd>{SOURCE[route]}</dd>
            </div>
          </dl>
        </div>

        <div {...stage(2)}>
          <p>The request goes on to the same path on the API, and the gate counts one call.</p>
          <dl className="facts glass">
            <div>
              <dt>Answer</dt>
              <dd className="mono">{'{"jsonrpc":"2.0","id":1,"result":"0x8f01a2b"}'}</dd>
            </div>
            <div>
              <dt>Counted</dt>
              <dd>1 call at 0.001 cUSDC</dd>
            </div>
          </dl>
          <p className="toast">
            <b>Off chain</b>Nothing is published at this stage
          </p>
        </div>

        <div {...stage(3)}>
          <p>The gate submits running totals in batches of up to 12 sessions. The amounts go in encrypted.</p>
          <div className="paper">
            <h3>Settlement batch</h3>
            <ul>
              <li>Charges the difference from the last recorded total</li>
              <li>Cannot take more than the buyer set aside</li>
              <li>Charges nothing if the same batch arrives twice</li>
            </ul>
            <p>Public: which sessions had usage, and when.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
