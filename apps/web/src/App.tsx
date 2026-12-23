import { useEffect, useState } from "react";
import { DeploymentNotice } from "./components/Deployment.tsx";
import { Header } from "./components/Header.tsx";
import { DisconnectButton, NetworkNotice, WalletStatus } from "./components/Wallet.tsx";
import { appLinks } from "./lib/nav.ts";
import { ROUTE_TITLES, routeFromHash } from "./lib/route.ts";
import type { Route } from "./lib/route.ts";
import { BuyerScreen } from "./screens/Buyer.tsx";
import { Home } from "./screens/Home.tsx";
import { How } from "./screens/How.tsx";
import { Privacy } from "./screens/Privacy.tsx";
import { SellerScreen } from "./screens/Seller.tsx";

/** What each page is for, under its title. */
const INTRO: Record<Exclude<Route, "home">, string> = {
  buyer: "Fund one balance, then give each app its own capped budget out of it.",
  seller: "List an API, put the gate in front of it, and withdraw what it earns.",
  privacy:
    "Every amount in NullFetch is encrypted on chain except one: the price a seller charges per call. This page says which numbers are encrypted, who holds the right to read each one, and what anyone watching learns regardless.",
  how: "You fund one balance, then give each app, agent or teammate its own capped budget out of it. Apps sign every request, so no reusable secret ever reaches the seller, and the contract can never let a seller take more than you set aside.",
};

export function App(): React.ReactElement {
  const [route, setRoute] = useState<Route>(() => routeFromHash(window.location.hash));

  useEffect(() => {
    const onHashChange = (): void => setRoute(routeFromHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.title = route === "home" ? "NullFetch" : `${ROUTE_TITLES[route]} - NullFetch`;
  }, [route]);

  return (
    <>
      <Header home="#/" links={appLinks(route)} action={<WalletStatus />} menuEnd={<DisconnectButton />} />
      <main className="wrap screen">
        {route === "home" ? null : (
          <header className="title">
            <h1>{ROUTE_TITLES[route]}</h1>
            <p>{INTRO[route]}</p>
          </header>
        )}
        <NetworkNotice />
        {route === "buyer" || route === "seller" ? <DeploymentNotice /> : null}
        {route === "home" ? <Home /> : null}
        {route === "buyer" ? <BuyerScreen /> : null}
        {route === "seller" ? <SellerScreen /> : null}
        {route === "privacy" ? <Privacy /> : null}
        {route === "how" ? <How /> : null}
      </main>
    </>
  );
}
