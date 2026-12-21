import { useEffect, useState } from "react";
import { DeploymentNotice } from "./components/Deployment.tsx";
import { NetworkNotice, WalletButton } from "./components/Wallet.tsx";
import { ROUTE_TITLES, routeFromHash } from "./lib/route.ts";
import type { Route } from "./lib/route.ts";
import { Home } from "./screens/Home.tsx";
import { Placeholder } from "./screens/Placeholder.tsx";

export function App() {
  const [route, setRoute] = useState<Route>(() => routeFromHash(window.location.hash));

  useEffect(() => {
    const onHashChange = (): void => setRoute(routeFromHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.title = route === "home" ? "NullFetch" : `${ROUTE_TITLES[route]} — NullFetch`;
  }, [route]);

  return (
    <>
      <header className="top">
        <div className="wrap">
          <a className="brand" href="#/">
            null<span>fetch</span>
          </a>
          <WalletButton />
        </div>
      </header>
      <main className="wrap">
        <nav className="tabs">
          <a href="#/buyer" aria-current={route === "buyer" ? "page" : undefined}>
            Buyer
          </a>
          <a href="#/seller" aria-current={route === "seller" ? "page" : undefined}>
            Seller
          </a>
          <a href="#/privacy" aria-current={route === "privacy" ? "page" : undefined}>
            Who can see what
          </a>
          <a href="#/how" aria-current={route === "how" ? "page" : undefined}>
            How it works
          </a>
        </nav>
        <NetworkNotice />
        {route === "buyer" || route === "seller" ? <DeploymentNotice /> : null}
        {route === "home" ? <Home /> : null}
        {route === "buyer" ? (
          <Placeholder
            title="Your balance and apps"
            what="Top up, reveal your balance, approve an app with its own budget, revoke it, and withdraw. Built next."
          />
        ) : null}
        {route === "seller" ? (
          <Placeholder
            title="Your APIs"
            what="Register an API, see open sessions, reveal revenue and withdraw it, and copy the gate snippet. Built next."
          />
        ) : null}
        {route === "privacy" ? (
          <Placeholder
            title="Who can see what"
            what="What is encrypted, who can read each number, what stays public, and what Nym does and does not hide. Built next."
          />
        ) : null}
        {route === "how" ? (
          <Placeholder title="How it works" what="Six steps, from topping up to settlement. Built next." />
        ) : null}
      </main>
    </>
  );
}
