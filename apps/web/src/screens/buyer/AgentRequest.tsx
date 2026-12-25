import { pairingCode } from "@nullfetch/client";
import type { Address } from "viem";

/**
 * Who is asking, when the page was opened from an agent's link.
 *
 * Anyone can send anyone such a link, with a key of their own in it. The code is worked out here from
 * the address in the link, so it matches what the buyer's agent shows only if the link came from that
 * agent, and nothing can be approved until the buyer says they have looked.
 */
export function AgentRequest({
  agent,
  matches,
  onMatches,
  onDismiss,
}: {
  agent: Address;
  matches: boolean;
  onMatches: (matches: boolean) => void;
  onDismiss: () => void;
}): React.ReactElement {
  return (
    <div className="inset">
      <h3>An agent is asking for a budget</h3>
      <p className="small">
        Whoever runs it can spend up to the cap you set below, until it expires or you revoke it. If you did not just
        ask an agent of yours for this, someone else sent you the link.
      </p>
      <p className="pairing">{pairingCode(agent)}</p>
      <p className="dim small breaks">{agent}</p>
      <p className="notice warn">
        Can your agent control this browser? Then it could tick the box and approve a budget for itself. Open the link
        on a device it cannot reach, with your wallet there.
      </p>
      <label className="check">
        <input type="checkbox" checked={matches} onChange={(event) => onMatches(event.target.checked)} />
        My agent shows this same code
      </label>
      <button type="button" className="ghost" onClick={onDismiss}>
        This is not my agent
      </button>
    </div>
  );
}
