import { describeCheck, missingFrom } from "../lib/providers.ts";
import type { Provider } from "../lib/providers.ts";
import { explorerAddress, shortAddress } from "../lib/format.ts";

/**
 * Whose listing it is, and whether their site says so.
 *
 * The web address comes first and largest, because it is the only part of a listing that cannot be copied.
 * The name is whatever the seller typed, so it is quoted and never stands alone.
 */
export function ProviderIdentity({ provider, explorer }: { provider: Provider; explorer: string }): React.ReactElement {
  return (
    <div className="provider">
      <div className="row-head">
        <h3 className="site">{provider.site}</h3>
        <CheckPill provider={provider} />
      </div>
      <ListedAs provider={provider} explorer={explorer} />
      <CheckText provider={provider} />
      <MissingWords provider={provider} />
    </div>
  );
}

export function CheckPill({ provider }: { provider: Provider }): React.ReactElement {
  const { tone, label } = describeCheck(provider);
  return <span className={provider.check === "checking" ? "pill" : `pill ${tone}`}>{label}</span>;
}

export function ListedAs({
  provider: { name, apiId, owner },
  explorer,
}: {
  provider: Provider;
  explorer: string;
}): React.ReactElement {
  return (
    <p className="small">
      Listed as &quot;{name}&quot;, #{apiId.toString(10)}, by{" "}
      <a
        className="addr"
        href={explorerAddress(explorer, owner)}
        title={owner}
        target="_blank"
        rel="noreferrer noopener"
      >
        {shortAddress(owner)}
      </a>
    </p>
  );
}

/** What the check found, and as a warning unless it is good news or not back yet. */
export function CheckText({ provider }: { provider: Provider }): React.ReactElement {
  const { tone, text } = describeCheck(provider);
  const quiet = tone === "ok" || provider.check === "checking";
  return <p className={quiet ? "dim small" : `notice ${tone} small`}>{text}</p>;
}

/** What keeps a confirmed listing off the main list. It can still be approved. */
export function MissingWords({ provider }: { provider: Provider }): React.ReactElement | null {
  const missing = missingFrom(provider);
  return missing === undefined ? null : <p className="notice warn small">This seller has given {missing} yet.</p>;
}

/** A listing the site has disowned leads to the one it named, and nowhere else. */
export function ProviderNextStep({
  provider: { check, apiId, names, site },
}: {
  provider: Provider;
}): React.ReactElement | null {
  if (check === "confirmed") {
    return (
      <a className="btn primary" href={`#/buyer?api=${apiId}`}>
        Approve an app
      </a>
    );
  }
  const { href, text } =
    check === "other"
      ? { href: `#/providers?api=${names}`, text: `See the listing ${site} names` }
      : { href: `#/buyer?api=${apiId}`, text: "Approve it anyway" };
  return check === "checking" || (check === "other" && names === undefined) ? null : (
    <p className="small">
      <a href={href}>{text}</a>
    </p>
  );
}
