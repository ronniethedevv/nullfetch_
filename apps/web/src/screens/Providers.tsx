import { useState } from "react";
import { cheapest } from "@nullfetch/client";
import { useApis } from "../hooks/useVaultReads.ts";
import { useProviders } from "../hooks/useProviders.ts";
import { Answering } from "../components/Answering.tsx";
import { useDeployment } from "../components/Deployment.tsx";
import { ProviderIdentity, ProviderNextStep } from "../components/ProviderIdentity.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { formatAmount } from "../lib/format.ts";
import { matchesSearch, splitByCheck } from "../lib/providers.ts";
import type { Provider } from "../lib/providers.ts";
import { TOKEN_DECIMALS } from "../lib/token.ts";

/**
 * Everyone selling through NullFetch, for someone deciding who to pay. No wallet needed.
 *
 * Anyone can register a listing, so what a buyer sees without asking is only what the sites themselves
 * have confirmed. The rest is one press away and says what is wrong with each. Nobody can buy a better
 * place: confirmed listings are in the order of their addresses.
 *
 * A card says what a provider does, what it costs and whether it answers. Everything else is on the
 * provider's own page.
 */
export function ProvidersScreen(): React.ReactElement {
  const deployment = useDeployment();
  const { apis, isLoading, error } = useApis(deployment?.vault);
  const providers = useProviders(deployment, apis);
  const [search, setSearch] = useState("");
  const [showRest, setShowRest] = useState(false);

  if (deployment === undefined) return <></>;

  const { confirmed, rest } = splitByCheck(providers.filter(({ active }) => active));
  const found = confirmed.filter((provider) => matchesSearch(provider, search));
  const checking = isLoading || providers.some(({ check }) => check === "checking");
  const unchecked = !checking && providers.some(({ check }) => check === "unknown");

  return (
    <>
      <ReadNotice failed={error !== null} />
      <label className="search">
        Search by address, name, route or what it does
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
        found.map((provider) => <ProviderCard key={provider.apiId.toString(10)} provider={provider} />)
      )}

      <section className="card split">
        <div>
          <h2>Confirmed by the site itself</h2>
          <p>
            Anyone can register a listing under any name and address, so NullFetch asks the site at each address which
            listing is its own. A lookalike address can confirm its own too, so read it letter by letter. None of this
            says that a provider is honest or any good.
          </p>
          {!checking && rest.length > 0 ? (
            <button type="button" className="ghost" aria-expanded={showRest} onClick={() => setShowRest(!showRest)}>
              {showRest
                ? "Hide the ones not confirmed"
                : `Show ${rest.length === 1 ? "one" : rest.length} not confirmed`}
            </button>
          ) : null}
        </div>
        <a className="btn" href="#/seller/add">
          List your API
        </a>
      </section>

      {showRest && !checking ? (
        <section className="card">
          <h2>Not confirmed</h2>
          <p>
            No site says any of these is its own. Some are tests or offline. Any could be a copy of a real provider.
          </p>
          <ul className="app-rows">
            {rest
              .filter((provider) => matchesSearch(provider, search))
              .map((provider) => (
                <li key={provider.apiId.toString(10)} className="app-row">
                  <ProviderIdentity provider={provider} explorer={deployment.explorer} />
                  <ProviderNextStep provider={provider} />
                </li>
              ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function ProviderCard({ provider }: { provider: Provider }): React.ReactElement {
  const { site, name, apiId, said } = provider;
  const { price, varies } = cheapest(provider.pricePerCall, said);
  const page = `#/providers?api=${apiId}`;
  return (
    <section className="card">
      <div className="row-head">
        <h2 className="site">
          <a href={page}>{site}</a>
        </h2>
        <span className="pill ok">Confirmed by this site</span>
      </div>
      <p className="saying">&quot;{said?.description ?? name}&quot;</p>
      <div className="spread">
        <p className="terms">
          <span>
            {varies ? "From " : ""}
            {formatAmount(price, TOKEN_DECIMALS)} cUSDC a call
          </span>
          <Answering said={said} />
        </p>
        <a className="btn" href={page}>
          See what it sells
        </a>
      </div>
    </section>
  );
}
