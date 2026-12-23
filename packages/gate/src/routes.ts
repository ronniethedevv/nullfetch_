import { GateStartupError } from "./errors.ts";

/** True when a request may be served. `path` is the signed path, with its query. */
export type RouteMatcher = (method: string, path: string) => boolean;

interface Route {
  method: string;
  path: string;
  prefix: boolean;
}

/**
 * Which routes this gate sells.
 *
 * A gate that forwards whole paths, and adds the seller's own key on the way, hands a paying caller
 * everything that key can reach: the admin routes, the ones that delete, the ones only the internal
 * network was meant to see. So the seller names what is for sale and the rest is refused before it
 * is forwarded or charged.
 *
 * Each entry is a method and a path, such as `GET /v1/users` or `POST /v1/search`. A `*` at the end
 * of the path matches anything after it, and `*` in place of the method matches any method. A path
 * is compared as it was signed and without its query, and case counts, so a spelling the list does
 * not cover is refused rather than let through.
 *
 * With no list at all, every route is served.
 */
export function parseRoutes(entries: readonly string[] | undefined): RouteMatcher {
  const routes = entries?.map(parseRoute);
  if (routes?.length === 0) {
    throw new GateStartupError("The route list is empty, so the gate would refuse every request.");
  }

  return (method, path) => {
    const query = path.indexOf("?");
    const pathname = query === -1 ? path : path.slice(0, query);
    if (climbs(pathname)) return false;
    if (routes === undefined) return true;
    return routes.some(
      (route) =>
        (route.method === "*" || route.method === method) &&
        (route.prefix ? pathname.startsWith(route.path) : pathname === route.path),
    );
  };
}

function parseRoute(entry: string): Route {
  const match = /^(\*|[A-Za-z]+)\s+(\/\S*)$/.exec(entry.trim());
  const [, method, pattern] = match ?? [];
  if (method === undefined || pattern === undefined) {
    throw new GateStartupError(
      `"${entry}" is not a route. Write a method and a path, such as "GET /v1/*", or "* /*" for everything.`,
    );
  }

  const prefix = pattern.endsWith("*");
  const path = prefix ? pattern.slice(0, -1) : pattern;
  // A pattern in a form no signed path ever takes would match nothing, and the seller would find
  // out from a buyer.
  if (path.includes("*") || new URL(`http://gate.invalid${path}`).pathname !== path) {
    throw new GateStartupError(
      `"${entry}" can never match. Leave out the query, use * only at the end, and write the path as it appears in a URL.`,
    );
  }
  return { method: method.toUpperCase(), path, prefix };
}

/**
 * Whether a path would climb out of its folder once a server decodes it.
 *
 * Plain `..` segments never get here, because the signed path is already canonical. An encoded
 * slash does: `/v1/..%2fadmin` is one harmless segment to a URL parser and `/admin` to a server
 * that decodes before it routes, which would step around both the route list and the base path.
 * `..;` is the same trick for servers that drop path parameters.
 */
function climbs(pathname: string): boolean {
  const decoded = pathname.replace(/%2e/gi, ".").replace(/%2f/gi, "/").replace(/%5c/gi, "\\").replace(/%3b/gi, ";");
  return /(^|[/\\])\.\.(;[^/\\]*)?([/\\]|$)/.test(decoded);
}
