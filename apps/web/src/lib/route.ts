/**
 * Routing, in the hash.
 *
 * The app is one static page, and the host serves the agent console with its own Content Security
 * Policy at its own path. A hash route keeps the whole app on one document, so no host rewrite
 * rule is needed and a refresh on any screen works.
 */
export const ROUTES = ["home", "providers", "buyer", "seller", "privacy", "how"] as const;

export type Route = (typeof ROUTES)[number];

export function routeFromHash(hash: string): Route {
  // As it may be typed, or as another program passes it on: in capitals, or with a slash or an anchor after it.
  const typed = hash.replace(/^#\/?/, "").split(/[?#]/)[0] ?? "";
  const name = typed.replace(/\/$/, "").toLowerCase();
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : "home";
}

export const ROUTE_TITLES: Record<Route, string> = {
  home: "NullFetch",
  providers: "Providers",
  buyer: "Your balance and apps",
  seller: "Your APIs",
  privacy: "Who can see what",
  how: "How it works",
};
