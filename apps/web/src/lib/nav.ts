import { ROUTE_TITLES, sectionOf } from "./route.ts";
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
  const section = current === "console" ? undefined : sectionOf(current);
  return [
    ...pages.map(({ route, label }) => ({ href: `${base}#/${route}`, label, current: section === route })),
    { href: "/agent.html", label: "Agent console", current: current === "console" },
  ];
}

/** Short, because four of them share a line on a phone. The page's own title says the rest. */
const PAGES: Readonly<Record<string, readonly (readonly [route: Route, label: string])[]>> = {
  buyer: [
    ["buyer", "Apps"],
    ["buyer/approve", "Approve"],
    ["buyer/money", "Money"],
    ["buyer/routing", "Routing"],
  ],
  seller: [
    ["seller", "Your APIs"],
    ["seller/add", "Add one"],
    ["seller/gate", "Gate"],
    ["seller/refund", "Refunds"],
  ],
  privacy: [
    ["privacy", "Amounts"],
    ["privacy/network", "Network"],
    ["privacy/limits", "Limits"],
    ["privacy/attacks", "Attacks"],
  ],
};

/** The pages of the section a route is in, when there is more than one to choose from. */
export function sectionLinks(current: Route): NavLink[] {
  return (PAGES[sectionOf(current)] ?? []).map(([route, label]) => ({
    href: `#/${route}`,
    label,
    current: route === current,
  }));
}
