import { Component, Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Header } from "./components/Header.tsx";
import { Landing } from "./landing/Landing.tsx";
import { appLinks } from "./lib/nav.ts";
import { pageTitle, routeFromHash } from "./lib/route.ts";
import type { Route } from "./lib/route.ts";

const loadApp = () => import("./AppShell.tsx");
const AppShell = lazy(loadApp);

/** Starts fetching the app when someone points at a way into it, so the click has less to wait for. */
function preload(event: { target: EventTarget }): void {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  // A failure here is not the reader's problem yet: `lazy` asks again on the click and reports it.
  if (link?.getAttribute("href")?.startsWith("#/") === true) void loadApp().catch(() => undefined);
}

/**
 * The landing page or the app, from the hash.
 *
 * The landing page is in the first download and the app is not: see `Landing.tsx`. Once the app has
 * been opened its providers stay mounted, so going back to read the landing page and returning does
 * not drop the wallet connection or ask for a permit's values again.
 */
export function Root(): React.ReactElement {
  const [hash, setHash] = useState(() => window.location.hash);
  const route = routeFromHash(hash);
  const [opened, setOpened] = useState(route !== "home");
  // One provider's page is not another's, though the route is the same. The landing page is one page,
  // whichever section of it the hash names.
  const page = route === "home" ? "home" : hash;
  const shown = useRef(page);

  useEffect(() => {
    const onHashChange = (): void => {
      setHash(window.location.hash);
      if (routeFromHash(window.location.hash) !== "home") setOpened(true);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.title = pageTitle(hash);
  }, [hash]);

  // A page opens at the top, and a link to a section of the landing page opens at that section. The
  // browser does neither by itself: `#/buyer` names no element, and `#call` is looked for before React
  // has drawn it.
  useLayoutEffect(() => {
    const section = page === "home" ? document.getElementById(window.location.hash.slice(1)) : null;
    if (section !== null) section.scrollIntoView({ behavior: "instant" });
    else if (shown.current !== page) window.scrollTo({ top: 0, behavior: "instant" });
    shown.current = page;
  }, [page]);

  return (
    <>
      {route === "home" ? (
        <div onPointerOver={preload} onFocus={preload}>
          <Landing />
        </div>
      ) : null}
      {opened ? (
        <LoadGuard>
          <Suspense fallback={route === "home" ? null : <Loading route={route} />}>
            <AppShell route={route} />
          </Suspense>
        </LoadGuard>
      ) : null}
    </>
  );
}

/** The app's own header and an empty page under it, so nothing jumps when the rest arrives. */
function Loading({ route }: { route: Route }): React.ReactElement {
  return (
    <>
      <Header home="#/" links={appLinks(route)} />
      <main className="wrap screen">
        <p className="dim" role="status">
          Loading the app.
        </p>
      </main>
    </>
  );
}

/**
 * Catches the app failing to download.
 *
 * A tab left open across a deploy asks for a file that no longer exists, and without this the page
 * goes blank with nothing said. Reloading fetches the current page and its current files.
 */
class LoadGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="wrap screen">
        <div className="notice err">
          <p>The app did not load. That can happen when it has been updated since this page was opened.</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload the page
          </button>
        </div>
      </main>
    );
  }
}
