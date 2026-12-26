import { DeploymentNotice } from "./components/Deployment.tsx";
import { Header } from "./components/Header.tsx";
import { SectionNav } from "./components/Page.tsx";
import { ConnectNotice, DisconnectButton, NetworkNotice, WalletStatus } from "./components/Wallet.tsx";
import { ATTACK_RUN } from "./lib/evidence.ts";
import { appLinks, sectionLinks } from "./lib/nav.ts";
import { ROUTE_TITLES, sectionOf } from "./lib/route.ts";
import type { Route } from "./lib/route.ts";
import { BuyerScreen } from "./screens/Buyer.tsx";
import { How } from "./screens/How.tsx";
import { Attacks, Limits, Network, Privacy } from "./screens/Privacy.tsx";
import { ProviderScreen } from "./screens/Provider.tsx";
import { ProvidersScreen } from "./screens/Providers.tsx";
import { SellerScreen } from "./screens/Seller.tsx";

/** What each page is for, under its title. A provider's page is headed by the provider. */
const INTRO: Record<Exclude<Route, "home" | "providers/one">, string> = {
  providers: "The APIs you can pay for with NullFetch, each under its own web address.",
  buyer: "Fund one balance, then give each app its own capped budget out of it.",
  "buyer/approve": "One API, one budget and an expiry. The app can never spend past them.",
  "buyer/money": "Your balance pays for every app you approve.",
  "buyer/routing": "Keeps your network address from the service this app reads the chain through.",
  seller: "What you sell, and what it has earned.",
  "seller/add": "One transaction puts it on the list that buyers choose from.",
  "seller/gate": "A small server next to your API that checks each call and counts it. Your code does not change.",
  "seller/refund":
    "From your revenue into the buyer's balance. The chain shows that you did, and only the two of you can read how much.",
  privacy: "Every amount is encrypted on chain except one: the price a seller charges per call.",
  "privacy/network":
    "Routing hides where a call came from. It is separate from the encryption, and covers something else.",
  "privacy/limits": "The gaps we know about. Each one follows from a choice made in the design.",
  "privacy/attacks": `Each attempt was aimed at one numbered rule from the threat model, on ${ATTACK_RUN.date.replaceAll(" ", "\u00a0")}.`,
  how: "You fund one balance, then give each app its own capped budget out of it. Apps sign every request, so no reusable secret ever reaches the seller.",
};

/** The app, on every route but the landing page's. `Root.tsx` owns the route. */
export function App({ route }: { route: Route }): React.ReactElement | null {
  if (route === "home") return null;
  const section = sectionOf(route);

  return (
    <>
      <Header home="#/" links={appLinks(route)} action={<WalletStatus />} menuEnd={<DisconnectButton />} />
      <main className="wrap screen">
        <SectionNav links={sectionLinks(route)} />
        {route === "providers/one" ? null : (
          <header className="title">
            <h1>{ROUTE_TITLES[route]}</h1>
            <p>{INTRO[route]}</p>
          </header>
        )}
        <ConnectNotice />
        <NetworkNotice />
        {section === "providers" || section === "buyer" || section === "seller" ? <DeploymentNotice /> : null}
        {route === "providers" ? <ProvidersScreen /> : null}
        {route === "providers/one" ? <ProviderScreen /> : null}
        {section === "buyer" ? <BuyerScreen route={route} /> : null}
        {section === "seller" ? <SellerScreen route={route} /> : null}
        {route === "privacy" ? <Privacy /> : null}
        {route === "privacy/network" ? <Network /> : null}
        {route === "privacy/limits" ? <Limits /> : null}
        {route === "privacy/attacks" ? <Attacks /> : null}
        {route === "how" ? <How /> : null}
      </main>
    </>
  );
}
