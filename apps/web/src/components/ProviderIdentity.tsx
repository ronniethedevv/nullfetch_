import { describeCheck } from "../lib/providers.ts";
import type { Provider } from "../lib/providers.ts";
import { explorerAddress, shortAddress } from "../lib/format.ts";

/**
 * Whose listing it is, and whether their site says so.
 *
 * The web address comes first and largest, because it is the only part of a listing that cannot be copied.
 * The name is whatever the seller typed, so it is quoted and never stands alone.
 *
 * `brief` leaves out what a confirmed listing has to say, for a list where every one says the same.
 */
export function ProviderIdentity({
  provider,
  explorer,
  brief = false,
  heading: Heading = "h3",
}: {
  provider: Provider;
  explorer: string;
  brief?: boolean;
  heading?: "h2" | "h3";
}): React.ReactElement {
  const { tone, label, text } = describeCheck(provider);
  return (
    <div className="provider">
      <div className="row-head">
        <Heading className="site">{provider.site}</Heading>
        <span className={provider.check === "checking" ? "pill" : `pill ${tone}`}>{label}</span>
      </div>
      <p className="small">
        Listed as &quot;{provider.name}&quot;, #{provider.apiId.toString(10)}, by{" "}
        <a
          className="addr"
          href={explorerAddress(explorer, provider.owner)}
          title={provider.owner}
          target="_blank"
          rel="noreferrer noopener"
        >
          {shortAddress(provider.owner)}
        </a>
      </p>
      {tone === "ok" || provider.check === "checking" ? (
        brief ? null : (
          <p className="dim small">{text}</p>
        )
      ) : (
        <p className={`notice ${tone} small`}>{text}</p>
      )}
    </div>
  );
}
