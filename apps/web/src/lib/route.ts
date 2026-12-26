/**
 * Routing, in the hash.
 *
 * The app is one static page, and the host serves the agent console with its own Content Security
 * Policy at its own path. A hash route keeps the whole app on one document, so no host rewrite
 * rule is needed and a refresh on any screen works.
 *
 * What stands before a slash is the section. A section with more than one page lists them under the
 * header, so that each can say one thing with room around it.
 */
export const ROUTE_TITLES = {
  home: "NullFetch",
  providers: "Providers",
  "providers/one": "Provider",
  buyer: "Your balance and apps",
  "buyer/approve": "Approve an app",
  "buyer/money": "Add or withdraw money",
  "buyer/routing": "Private routing",
  seller: "Your APIs",
  "seller/add": "Add an API",
  "seller/gate": "Run the gate",
  "seller/refund": "Give money back",
  privacy: "Who can see what",
  "privacy/network": "What the network sees",
  "privacy/limits": "What it does not do",
  "privacy/attacks": "Attacks on the live vault",
  how: "How it works",
} as const;

export type Route = keyof typeof ROUTE_TITLES;

export const ROUTES = Object.keys(ROUTE_TITLES) as Route[];

export function sectionOf(route: Route): string {
  return route.split("/")[0] ?? route;
}

export function routeFromHash(hash: string): Route {
  // As it may be typed, or as another program passes it on: in capitals, or with a slash or an anchor after it.
  const [typed = "", query = ""] = hash.replace(/^#\/?/, "").split(/[?#]/);
  const name = typed.replace(/\/+$/, "").toLowerCase();
  const route = ROUTES.find((each) => each === name) ?? ROUTES.find((each) => each === name.split("/")[0]) ?? "home";

  // A link to one listing or from one agent names the section, and is about one page of it.
  const about = new URLSearchParams(query);
  if (route === "providers" && about.has("api")) return "providers/one";
  if (route === "buyer" && (about.has("api") || about.has("app"))) return "buyer/approve";
  return route;
}

/** For the browser's tab and its history, where two providers have to be told apart. */
export function pageTitle(hash: string): string {
  const route = routeFromHash(hash);
  if (route === "home") return ROUTE_TITLES.home;
  const [, listing = ""] = /[?&]api=(\d+)/.exec(hash) ?? [];
  const name = route === "providers/one" && listing !== "" ? `Provider #${listing}` : ROUTE_TITLES[route];
  return `${name} - ${ROUTE_TITLES.home}`;
}
