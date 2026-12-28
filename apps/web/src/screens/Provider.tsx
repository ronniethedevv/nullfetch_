import type { ReactNode } from "react";
import { INFO_PATH, cheapest, publicOrigin } from "@nullfetch/client";
import type { SiteAnswer } from "@nullfetch/client";
import { Answering } from "../components/Answering.tsx";
import { useDeployment } from "../components/Deployment.tsx";
import { Arrow } from "../components/Icons.tsx";
import { CheckPill, CheckText, ListedAs, MissingWords, ProviderNextStep } from "../components/ProviderIdentity.tsx";
import { ReadNotice } from "../components/ReadNotice.tsx";
import { CopyButton } from "../components/Value.tsx";
import { useLinkedApi } from "../hooks/useLinkedApi.ts";
import { useProviders } from "../hooks/useProviders.ts";
import { useApis } from "../hooks/useVaultReads.ts";
import { formatAmount, formatBytes } from "../lib/format.ts";
import { providerLink, requestText } from "../lib/providers.ts";
import type { Provider } from "../lib/providers.ts";
import { TOKEN_DECIMALS } from "../lib/token.ts";
import { isLinkableEndpoint } from "../lib/vault.ts";

/**
 * One provider: what it sells, what that costs, how to call it, and whose it is.
 *
 * Everything under "What it sells" and "Examples" is what the provider's own site says, shown as text and only
 * once that site has confirmed the listing. The page says that they are the seller's words, because a listing
 * that is confirmed can still describe itself any way it likes.
 */
export function ProviderScreen(): React.ReactElement {
  const deployment = useDeployment();
  const { apis, isLoading, error } = useApis(deployment?.vault);
  const providers = useProviders(deployment, apis);
  const linked = useLinkedApi();
  const provider = providers.find(({ apiId }) => apiId === linked);

  return (
    <>
      <p className="back">
        <a href="#/providers">
          <Arrow /> Every provider
        </a>
      </p>
      <ReadNotice failed={error !== null} />
      {deployment === undefined ? null : provider !== undefined ? (
        <ProviderPage provider={provider} explorer={deployment.explorer} />
      ) : (
        <p className="dim" role="status">
          {linked === undefined
            ? "That link does not name a listing."
            : isLoading
              ? "Reading the listing."
              : error !== null
                ? "This listing could not be read. Reload the page in a minute."
                : `There is no listing #${linked}.`}
        </p>
      )}
    </>
  );
}

function ProviderPage({ provider, explorer }: { provider: Provider; explorer: string }): React.ReactElement {
  const { site, check, active, apiId, endpoint, pricePerCall, said } = provider;
  const { price, varies } = cheapest(pricePerCall, said);
  return (
    <>
      <header className="title">
        <div className="row-head">
          <h1 className="site">{site}</h1>
          <CheckPill provider={provider} />
        </div>
        {said?.description === undefined ? null : <p>&quot;{said.description}&quot;</p>}
      </header>

      <section className="card split">
        <div>
          <p className="figure price">
            {formatAmount(price, TOKEN_DECIMALS)} <span className="unit">cUSDC a call{varies ? " and up" : ""}</span>
          </p>
          {said?.asked === undefined ? null : (
            <p>
              <Answering said={said} />
              <br />
              <span className="dim small">Timed at the seller&apos;s gate, not the API behind it.</span>
            </p>
          )}
          {active ? null : <p className="notice err small">This provider is taking no new apps at the moment.</p>}
          {check === "confirmed" ? <MissingWords provider={provider} /> : <CheckText provider={provider} />}
        </div>
        <div className="buttons">
          {active ? <ProviderNextStep provider={provider} /> : null}
          {said?.docs === undefined ? null : (
            <a className="btn" href={said.docs} target="_blank" rel="noreferrer noopener">
              Documentation
            </a>
          )}
        </div>
      </section>

      {said === undefined ? null : (
        <>
          <WhatItSells said={said} price={pricePerCall} />
          <Terms said={said} />
          <Examples said={said} />
        </>
      )}

      <section className="card split">
        <div>
          <h2>About this listing</h2>
          <ListedAs provider={provider} explorer={explorer} />
          {check === "confirmed" ? (
            <>
              <CheckText provider={provider} />
              <p className="dim small">
                What it sells, its limits and the examples are the seller&apos;s own words, from{" "}
                <a href={`${publicOrigin(endpoint)}${INFO_PATH}`} target="_blank" rel="noreferrer noopener">
                  {site}
                  {INFO_PATH}
                </a>
                . The seller can change them. Your cap still holds.
              </p>
            </>
          ) : null}
        </div>
        {check === "confirmed" ? (
          <CopyButton text={providerLink(apiId, window.location.origin)} label="Copy a link to this page" />
        ) : null}
      </section>
    </>
  );
}

function WhatItSells({ said: { routes, limits }, price }: { said: SiteAnswer; price: bigint }): React.ReactElement {
  return (
    <section className="card w7 fill">
      <h2>What it sells</h2>
      <ul className="prices">
        {routes.map(({ method, path, units }) => (
          <li key={`${method} ${path}`}>
            <code>
              {method === "any" ? "" : `${method} `}
              {path}
            </code>
            <span>{formatAmount(price * BigInt(units), TOKEN_DECIMALS)} cUSDC</span>
          </li>
        ))}
      </ul>
      {limits === undefined ? null : (
        <>
          <h3>Limits</h3>
          <p>{limits}</p>
        </>
      )}
    </section>
  );
}

/** What the gate itself holds to, whatever the API behind it does. */
function Terms({ said }: { said: SiteAnswer }): React.ReactElement {
  const { notCharged, maxBodyBytes, apiLearnsWhoIsCalling, signsReceipts, takesX402 } = said;
  return (
    <section className="card w5 fill">
      <h2>Terms</h2>
      <dl className="facts">
        {notCharged === undefined ? null : (
          <Term name="Errors">
            {notCharged === "4xx and 5xx" ? "Never charged" : "4xx answers are charged, except 401. 5xx never are."}
          </Term>
        )}
        {maxBodyBytes === undefined ? null : <Term name="Largest request">{formatBytes(maxBodyBytes)}</Term>}
        {apiLearnsWhoIsCalling === undefined ? null : (
          <Term name="Who is calling">
            {apiLearnsWhoIsCalling ? "Passed on to the API" : "Known to the seller's gate, not passed on to the API"}
          </Term>
        )}
        {signsReceipts === undefined ? null : (
          <Term name="Receipts">
            {signsReceipts ? "Signed by the seller, for ten minutes after an answer" : "None"}
          </Term>
        )}
        {takesX402 === true ? <Term name="Also takes">x402 payments, which are public</Term> : null}
      </dl>
    </section>
  );
}

function Term({ name, children }: { name: string; children: ReactNode }): React.ReactElement {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Examples({ said: { examples, routes } }: { said: SiteAnswer }): React.ReactElement | null {
  if (examples.length === 0) return null;
  return (
    <section className="card">
      <h2>Examples</h2>
      {examples.map((example, index) => (
        <details key={index} className="example" open={index === 0}>
          <summary>
            <span>
              {example.description}
              {routes.length > 1 ? (
                <code>
                  {example.method} {example.path.split("?")[0]}
                </code>
              ) : null}
            </span>
          </summary>
          <div className="halves">
            <div>
              <h3>Send</h3>
              <pre className="snippet">{requestText(example)}</pre>
            </div>
            {example.answer === undefined ? null : (
              <div>
                <h3>Get back</h3>
                <pre className="snippet">{example.answer}</pre>
              </div>
            )}
          </div>
        </details>
      ))}
    </section>
  );
}
