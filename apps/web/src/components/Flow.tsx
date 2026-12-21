/**
 * The shape of the thing, in one picture.
 *
 * It is a picture and nothing depends on it: the six steps underneath say the same in words, and
 * the SVG carries a title and a description for a screen reader. It is drawn in the page's own
 * tokens rather than fixed colours, so it follows the theme instead of sitting on top of it.
 *
 * Kept at one size and allowed to scroll on a narrow screen. Shrinking it to fit 360px would put
 * the labels at nine pixels, which is not a diagram anyone reads.
 */
export function Flow(): React.ReactElement {
  return (
    <figure className="flow">
      <svg viewBox="0 0 520 240" role="img" aria-labelledby="flow-title flow-desc">
        <title id="flow-title">How money and calls move through NullFetch</title>
        <desc id="flow-desc">
          You deposit into the vault and approve an app with a capped budget. The app sends signed calls to the seller's
          gate, which forwards them to the API. The gate settles the usage back to the vault.
        </desc>

        <g className="flow-box">
          <rect x="8" y="16" width="130" height="52" rx="2" />
          <text x="73" y="40">
            You
          </text>
          <text x="73" y="56" className="flow-sub">
            encrypted balance
          </text>
        </g>

        <g className="flow-box">
          <rect x="222" y="16" width="140" height="52" rx="2" />
          <text x="292" y="40">
            Vault
          </text>
          <text x="292" y="56" className="flow-sub">
            on BNB Chain
          </text>
        </g>

        <g className="flow-box">
          <rect x="8" y="172" width="130" height="52" rx="2" />
          <text x="73" y="196">
            Your app
          </text>
          <text x="73" y="212" className="flow-sub">
            holds a session key
          </text>
        </g>

        <g className="flow-box">
          <rect x="222" y="172" width="140" height="52" rx="2" />
          <text x="292" y="196">
            Seller's gate
          </text>
          <text x="292" y="212" className="flow-sub">
            checks and counts
          </text>
        </g>

        <g className="flow-box">
          <rect x="400" y="172" width="112" height="52" rx="2" />
          <text x="456" y="202">
            The API
          </text>
        </g>

        <defs>
          <marker id="flow-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" className="flow-head" />
          </marker>
        </defs>

        <g className="flow-line">
          <line x1="138" y1="42" x2="216" y2="42" markerEnd="url(#flow-arrow)" />
          <line x1="73" y1="68" x2="73" y2="166" markerEnd="url(#flow-arrow)" />
          <line x1="138" y1="198" x2="216" y2="198" markerEnd="url(#flow-arrow)" />
          <line x1="362" y1="198" x2="394" y2="198" markerEnd="url(#flow-arrow)" />
          <line x1="292" y1="172" x2="292" y2="74" markerEnd="url(#flow-arrow)" />
        </g>

        <g className="flow-label">
          <text x="177" y="34" textAnchor="middle">
            deposit
          </text>
          <text x="83" y="112" textAnchor="start">
            approve,
          </text>
          <text x="83" y="126" textAnchor="start">
            with a cap
          </text>
          <text x="177" y="190" textAnchor="middle">
            signed call
          </text>
          <text x="300" y="118" textAnchor="start">
            settles
          </text>
          <text x="300" y="132" textAnchor="start">
            usage
          </text>
        </g>
      </svg>
      <figcaption className="dim small">
        What you set aside, what the app spends and what the seller earns are encrypted the whole way round. The price
        per call is the only money value anyone else can read.
      </figcaption>
    </figure>
  );
}
