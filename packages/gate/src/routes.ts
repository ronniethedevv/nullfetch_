import { GateStartupError } from "./errors.ts";

/** One entry of the list, as the seller wrote it. */
export interface Route {
  /** Upper case, or `*` for any. */
  method: string;
  /** As written, with its `*` when it has one. */
  path: string;
  /** What one call costs, as a multiple of the listing's price. */
  units: bigint;
}

/** What a gate sells. A `path` given to it is the signed path, with its query. */
export interface RouteTable {
  readonly routes: readonly Route[];
  /** What this call costs, as a multiple of the listing's price, or undefined when it is not for sale. */
  unitsFor(method: string, path: string): bigint | undefined;
  /** Whether any method at all is for sale here. */
  sells(path: string): boolean;
}

interface Pattern {
  method: string;
  path: string;
  prefix: boolean;
  /** `path` with everything taken out that some servers ignore. */
  loose: string;
  units: bigint;
}

/**
 * Which routes this gate sells, and for how much.
 *
 * A gate that forwards whole paths, and adds the seller's own key on the way, hands a paying caller
 * everything that key can reach: the admin routes, the ones that delete, the ones only the internal
 * network was meant to see. So the seller names what is for sale and the rest is refused before it
 * is forwarded or charged.
 *
 * Each entry is a method and a path, such as `GET /v1/users` or `POST /v1/search x5`. A `*` at the
 * end of the path matches anything after it, and `*` in place of the method matches any method. A
 * path is compared as it was signed and without its query, and case counts, so a spelling the list
 * does not cover is refused rather than let through.
 *
 * `x5` makes a call cost five times the listing's price. Where several entries match, the most
 * specific one sets the price, whatever order they are in, and one that names this very path always
 * does.
 *
 * With no list at all, every route is served at the listing's price.
 */
export function parseRoutes(entries: readonly string[] = ["* /*"]): RouteTable {
  if (entries.length === 0) {
    throw new GateStartupError("The route list is empty, so the gate would refuse every request.");
  }
  const patterns = entries.map(parseRoute);
  for (const [index, pattern] of patterns.entries()) {
    const twin = patterns.findIndex(
      (other) => other.method === pattern.method && other.path === pattern.path && other.prefix === pattern.prefix,
    );
    if (twin !== index && patterns[twin]?.units !== pattern.units) {
      throw new GateStartupError(`"${entries[index]}" is on the route list twice, at two prices.`);
    }
  }

  return {
    routes: patterns.map(({ method, path, prefix, units }) => ({ method, path: prefix ? `${path}*` : path, units })),

    unitsFor(method, path) {
      const pathname = withoutQuery(path);
      if (isMisleading(pathname)) return undefined;
      const strict = mostSpecific(patterns.filter((pattern) => matches(pattern, method, pathname)));
      if (strict === undefined) return undefined;
      // The seller named this path and gave it a price, which `/nf/info` shows. No guess about how
      // their server reads it is better than that.
      if (!strict.prefix) return strict.units;
      const loose = mostSpecific(patterns.filter((pattern) => matchesLoosely(pattern, method, pathname)));
      return loose !== undefined && loose.units > strict.units ? loose.units : strict.units;
    },

    sells(path) {
      const pathname = withoutQuery(path);
      return !isMisleading(pathname) && patterns.some((pattern) => matches(pattern, pattern.method, pathname));
    },
  };
}

function parseRoute(entry: string): Pattern {
  const match = /^(\*|[A-Za-z]+)\s+(\/\S*)(?:\s+x(\d{1,9}))?$/.exec(entry.trim());
  const [, method, pattern, multiple] = match ?? [];
  if (method === undefined || pattern === undefined) {
    throw new GateStartupError(
      `"${entry}" is not a route. Write a method and a path, such as "GET /v1/*", or "* /*" for everything. Add a price after it if it is not the listing's, such as "POST /v1/search x5".`,
    );
  }
  const units = multiple === undefined ? 1n : BigInt(multiple);
  if (units === 0n) throw new GateStartupError(`"${entry}" would be free. A route on the list costs at least x1.`);

  const prefix = pattern.endsWith("*");
  const path = prefix ? pattern.slice(0, -1) : pattern;
  // A pattern in a form no signed path ever takes would match nothing, and the seller would find
  // out from a buyer.
  if (path.includes("*") || new URL(`http://gate.invalid${path}`).pathname !== path) {
    throw new GateStartupError(
      `"${entry}" can never match. Leave out the query, use * only at the end, and write the path as it appears in a URL.`,
    );
  }
  return { method: method.toUpperCase(), path, prefix, loose: loosen(path), units };
}

function matches(pattern: Pattern, method: string, pathname: string): boolean {
  if (pattern.method !== "*" && pattern.method !== method) return false;
  return pattern.prefix ? pathname.startsWith(pattern.path) : pathname === pattern.path;
}

/**
 * Whether a server could take this request for the route in the pattern, spelled another way.
 *
 * Used for the price and never for whether to serve. With `GET /v1/*` beside `GET /v1/report x20`,
 * a request for `/v1/Report/` is on sale through the first, and a server that ignores case and a
 * trailing slash runs the report. Priced by its spelling, the dear route would cost whatever the
 * wildcard does to anyone who added a slash. The same goes for `/v1/report.json`, which some
 * frameworks take as asking for the report in a format.
 */
function matchesLoosely(pattern: Pattern, method: string, pathname: string): boolean {
  // Many frameworks answer a HEAD by running the GET.
  const asked = method === "HEAD" ? "GET" : method;
  if (pattern.method !== "*" && pattern.method !== method && pattern.method !== asked) return false;
  const loose = withoutSlash(loosen(pathname));
  // With the slash put back, or `/v1/search` would not be under `/v1/search/*`.
  if (pattern.prefix) return `${loose}/`.startsWith(pattern.loose);
  const exact = withoutSlash(pattern.loose);
  return loose === exact || loose.replace(/\.[a-z0-9]{1,5}$/, "") === exact;
}

/** An exact path over a wildcard, then the longer path, then a named method over any, then the dearer. */
function mostSpecific(patterns: readonly Pattern[]): Pattern | undefined {
  return patterns.reduce<Pattern | undefined>((best, pattern) => {
    if (best === undefined) return pattern;
    if (best.prefix !== pattern.prefix) return best.prefix ? pattern : best;
    if (best.path.length !== pattern.path.length) return best.path.length < pattern.path.length ? pattern : best;
    if ((best.method === "*") !== (pattern.method === "*")) return best.method === "*" ? pattern : best;
    return pattern.units > best.units ? pattern : best;
  }, undefined);
}

/** One spelling for the ones servers commonly treat alike: case, encoding, spaces, doubled slashes, `;x`. */
function loosen(pathname: string): string {
  return decode(pathname)
    .normalize("NFKC")
    .replaceAll("\\", "/")
    .replace(/[?#].*$/s, "")
    .replace(/;[^/]*/g, "")
    .replace(/\s+(?=\/|$)/g, "")
    .replace(/\/(\.?\/)+/g, "/")
    .toLowerCase();
}

/** Decoded until nothing changes, for a server behind another server that has each decoded it once. */
function decode(pathname: string): string {
  let bytes = pathname;
  for (;;) {
    const next = bytes.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === bytes) return Buffer.from(bytes, "latin1").toString("utf8");
    bytes = next;
  }
}

function withoutSlash(path: string): string {
  return path.replace(/\/\.?$/, "");
}

function withoutQuery(path: string): string {
  const query = path.indexOf("?");
  return query === -1 ? path : path.slice(0, query);
}

/**
 * Whether a path could mean something else to the server it is sent to, once that decodes it.
 *
 * A control character has no business in a path, and some routers stop reading at one: with a newline
 * on the end, `/v1/report%0A` is the report to any framework that matches with a `$`.
 *
 * The rest is about climbing out of a folder.
 *
 * Plain `..` segments never get here, because the signed path is already canonical. An encoded
 * slash does: `/v1/..%2fadmin` is one harmless segment to a URL parser and `/admin` to a server
 * that decodes before it routes, which would step around both the route list and the base path.
 * `..;` is the same trick for servers that drop path parameters.
 */
function isMisleading(pathname: string): boolean {
  const decoded = decode(pathname);
  return /[\u0000-\u001f\u007f-\u009f]/.test(decoded) || /(^|[/\\])\.\.(;[^/\\]*)?([/\\]|$)/.test(decoded);
}
