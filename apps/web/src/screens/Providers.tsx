import { useState } from "react";
import { useApis } from "../hooks/useVaultReads.ts";
import { useLinkedApi } from "../hooks/useLinkedApi.ts";
import { useProviders } from "../hooks/useProviders.ts";
import { ProviderIdentity } from "../components/ProviderIdentity.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { CopyButton } from "../components/Value.tsx";
import { CHAIN } from "../config/rpc.ts";
import { readDeployment } from "../lib/deployment.ts";
import { formatAmount } from "../lib/format.ts";
import { matchesSearch, providerLink, splitByCheck } from "../lib/providers.ts";
import type { Provider } from "../lib/providers.ts";
import { TOKEN_DECIMALS } from "../lib/token.ts";

/** Past this the card is a price list, and the site has the whole of it. */
const ROUTES_SHOWN = 6;

/**
 * Everyone selling through NullFetch, for someone deciding who to pay. No wallet needed.
 *
 * Anyone can register a listing, so what a buyer sees without asking is only what the sites themselves
 * have confirmed. The rest is one press away and says what is wrong with each. Nobody can buy a better
 * place: confirmed listings are in the order of their addresses.
 */
export function ProvidersScreen(): React.ReactElement {
  const state = readDeployment(CHAIN.id);
  const deployment = state.status === "ready" ? state.deployment : undefined;
  const { apis, isLoading, error } = useApis(deployment?.vault);
  const providers = useProviders(deployment, apis);
  const linked = useLinkedApi();
  const [search, setSearch] = useState("");
  const [showRest, setShowRest] = useState(false);

  if (deployment === undefined) return <></>;
  const { explorer } = deployment;

  if (linked !== undefined) {
    const provider = providers.find(({ apiId }) => apiId === linked);
    return (
      <>
        <ReadNotice failed={error !== null} />
        {provider !== undefined ? (
          <ProviderCard provider={provider} explorer={explorer} />
        ) : (
          <p className="dim" role="status">
            {isLoading
              ? "Reading the listing."
              : error !== null
                ? "This listing could not be read. Reload the page in a minute."
                : `There is no listing #${linked}.`}
          </p>
        )}
        <p>
          <a href="#/providers">See every provider</a>
        </p>
      </>
    );
  }

  const { confirmed, rest } = splitByCheck(providers.filter(({ active }) => active));
  const found = confirmed.filter((provider) => matchesSearch(provider, search));
  const checking = isLoading || providers.some(({ check }) => check === "checking");
  const unchecked = !checking && providers.some(({ check }) => check === "unknown");

  return (
    <>
      <ReadNotice failed={error !== null} />
      <label className="search">
        Search by address, name or route
        <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>

      {checking ? (
        <p className="dim" role="status">
          Asking each site whether its listing is its own.
        </p>
      ) : found.length === 0 ? (
        <p className="dim" role="status">
          {confirmed.length > 0
            ? "No confirmed provider matches that."
            : error !== null
              ? "The listings could not be read, so this page cannot say who is confirmed. Reload it in a minute."
              : unchecked
                ? "The sites could not be asked just now, so no provider is confirmed. Reload the page in a minute."
                : "No provider is confirmed yet."}
        </p>
      ) : (
        found.map((provider) => (
          <ProviderCard key={provider.apiId.toString(10)} provider={provider} explorer={explorer} />
        ))
      )}

      {!checking && rest.length > 0 ? (
        <section className="card">
          <h2>Not confirmed</h2>
          <p>
            {rest.length === 1 ? "One more listing" : `${rest.length} more listings`}. No site says any of these is its
            own. Some are tests or offline, and any of them could be a copy of a real provider.
          </p>
          <button type="button" className="ghost" aria-expanded={showRest} onClick={() => setShowRest(!showRest)}>
            {showRest ? "Hide them" : "Show them"}
          </button>
          {showRest ? (
            <ul className="app-rows">
              {rest
                .filter((provider) => matchesSearch(provider, search))
                .map((provider) => (
                  <li key={provider.apiId.toString(10)} className="app-row">
                    <ProviderIdentity provider={provider} explorer={explorer} />
                    <NextStep provider={provider} />
                  </li>
                ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section className="card split">
        <div>
          <h2>What confirmed means</h2>
          <p>
            Anyone can register a listing, under any name and any address. So NullFetch asks the site at each address
            which listing is its own, and only the owner of that site can change the answer. A lookalike address can
            still confirm its own listing, so read the address letter by letter. It does not say a provider is honest or
            any good, and nobody at NullFetch has picked them.
          </p>
        </div>
        <a className="btn" href="#/seller">
          List your API
        </a>
      </section>
    </>
  );
}

function ProviderCard({ provider, explorer }: { provider: Provider; explorer: string }): React.ReactElement {
  const { routes, pricePerCall, docs, active, apiId, check } = provider;
  const price = (units: number): string => `${formatAmount(pricePerCall * BigInt(units), TOKEN_DECIMALS)} cUSDC`;
  return (
    <section className="card">
      <ProviderIdentity provider={provider} explorer={explorer} heading="h2" brief />
      {routes.length === 0 ? (
        <p className="small">{price(1)} a call, or a multiple of it for some routes.</p>
      ) : (
        <ul className="prices">
          {routes.slice(0, ROUTES_SHOWN).map(({ method, path, units }) => (
            <li key={`${method} ${path}`}>
              <code>
                {method === "any" ? "" : `${method} `}
                {path}
              </code>
              <span>{price(units)}</span>
            </li>
          ))}
          {routes.length > ROUTES_SHOWN ? (
            <li className="dim">
              and {routes.length - ROUTES_SHOWN} more, at {provider.site}/nf/info
            </li>
          ) : null}
        </ul>
      )}
      {active ? null : <p className="notice err small">This provider is taking no new apps at the moment.</p>}
      <div className="buttons">
        {active ? <NextStep provider={provider} /> : null}
        {check === "confirmed" ? (
          <CopyButton text={providerLink(apiId, window.location.origin)} label="Copy a link to this" />
        ) : null}
        {docs === undefined ? null : (
          <a className="btn" href={docs} target="_blank" rel="noreferrer noopener">
            Documentation
          </a>
        )}
      </div>
    </section>
  );
}

/** A listing the site has disowned leads to the one it named, and nowhere else. */
function NextStep({ provider: { check, apiId, names, site } }: { provider: Provider }): React.ReactElement | null {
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
