import { ROUTE_TITLES } from "./route.ts";
import type { Route } from "./route.ts";

export interface NavLink {
  href: string;
  label: string;
  current?: boolean;
}

/**
 * The app's pages, for the header.
 *
 * The agent console is a separate document with its own security policy, so its header is on another
 * page and needs a `base` to get back to this one.
 */
export function appLinks(current: Route | "console", base = ""): NavLink[] {
  const pages: { route: Route; label: string }[] = [
    { route: "providers", label: ROUTE_TITLES.providers },
    { route: "buyer", label: "Buyer" },
    { route: "seller", label: "Seller" },
    { route: "privacy", label: ROUTE_TITLES.privacy },
    { route: "how", label: ROUTE_TITLES.how },
  ];
  return [
    ...pages.map(({ route, label }) => ({ href: `${base}#/${route}`, label, current: current === route })),
    { href: "/agent.html", label: "Agent console", current: current === "console" },
  ];
}
