/**
 * The positive half of the Routing Report: did the request actually leave from somewhere else?
 *
 * An echo service is fetched twice, once directly and once through the tunnel. Two different
 * addresses prove the routed request did not leave from this machine's own address. Then the
 * routed address is looked up in Nym's published set of active exit gateways, which turns "the
 * two differ" into "the destination saw a Nym exit".
 *
 * No address is kept in full. The direct leg records whoever ran the report, and the report is
 * uploaded as a workflow artifact, so a full address there would publish a home or mobile address
 * and would contradict this project's own rule never to log client addresses.
 */

/** Tried in order; the first that answers on both paths is used. */
export const ECHO_SERVICES: readonly string[] = [
  "https://api.ipify.org",
  "https://icanhazip.com",
  "https://checkip.amazonaws.com",
];

/** Marked unstable by Nym, so a failed lookup is `unknown`, never a failed check. */
export const EXIT_SET_URL = "https://validator.nymtech.net/api/v1/unstable/nym-nodes/skimmed/exit-gateways/active";

export interface SourceCheck {
  /** Which echo service answered, or undefined when none did. */
  service?: string;
  /** The whole point of the check: the two legs left from different addresses. */
  routedSourceDiffersFromDirect: boolean;
  /** `true`, `false`, or `unknown` when the exit set could not be read. */
  routedSourceIsKnownNymExit: boolean | "unknown";
  /** Truncated, and only ever truncated. */
  directSource?: string;
  routedSource?: string;
  /** What went wrong, when the check could not be made. */
  note?: string;
}

export interface SourceCheckOptions {
  /** The routed fetch. Must fail closed: a direct answer here would make the check a lie. */
  routedFetch: typeof globalThis.fetch;
  directFetch?: typeof globalThis.fetch;
  services?: readonly string[];
  /** Fetches Nym's active exit set. Defaults to the direct fetch: it is public data. */
  exitSetUrl?: string;
}

export async function checkSourceAddress(options: SourceCheckOptions): Promise<SourceCheck> {
  const direct = options.directFetch ?? globalThis.fetch;
  const services = options.services ?? ECHO_SERVICES;

  for (const service of services) {
    const directAddress = await echo(direct, service);
    if (directAddress === undefined) continue;
    const routedAddress = await echo(options.routedFetch, service);
    if (routedAddress === undefined) continue;

    const check: SourceCheck = {
      service,
      routedSourceDiffersFromDirect: directAddress !== routedAddress,
      routedSourceIsKnownNymExit: await isKnownNymExit(direct, routedAddress, options.exitSetUrl ?? EXIT_SET_URL),
    };
    const directShort = truncate(directAddress);
    const routedShort = truncate(routedAddress);
    if (directShort !== undefined) check.directSource = directShort;
    if (routedShort !== undefined) check.routedSource = routedShort;
    return check;
  }

  return {
    routedSourceDiffersFromDirect: false,
    routedSourceIsKnownNymExit: "unknown",
    note: "No echo service answered on both paths, so the source address could not be compared.",
  };
}

/**
 * One echo service, asked once.
 *
 * Exported for the browser console, whose comparison is a direct echo against the seller's own
 * `/nf/whoami` answer rather than the same echo service on both paths. Reusing this keeps the
 * answer bounded in the same way in both places: an echo service that answers with a page of HTML
 * instead of an address would otherwise end up rendered as "your address".
 */
export async function readEchoAddress(fetchFn: typeof globalThis.fetch, service: string): Promise<string | undefined> {
  return echo(fetchFn, service);
}

async function echo(fetchFn: typeof globalThis.fetch, service: string): Promise<string | undefined> {
  try {
    const response = await fetchFn(service, { headers: { accept: "text/plain" }, redirect: "error" });
    if (!response.ok) return undefined;
    const text = (await response.text()).trim();
    return text.length === 0 || text.length > 64 ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * Whether an address is in Nym's active exit set.
 *
 * The endpoint is marked unstable, and the set changes, so a failure is `unknown`. Reporting
 * `false` because a URL moved would turn a working tunnel into a failed check.
 */
export async function isKnownNymExit(
  fetchFn: typeof globalThis.fetch,
  address: string,
  url: string = EXIT_SET_URL,
): Promise<boolean | "unknown"> {
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!response.ok) return "unknown";
    const payload = (await response.json()) as unknown;
    const addresses = collectAddresses(payload);
    if (addresses.size === 0) return "unknown";
    return addresses.has(address);
  } catch {
    return "unknown";
  }
}

/**
 * Every address anywhere in the exit set's payload.
 *
 * Walked rather than read from a fixed path on purpose: the endpoint says of itself that its shape
 * is unstable, and a hard-coded path that moved would silently return an empty set, which reads as
 * "not a Nym exit".
 */
function collectAddresses(payload: unknown): Set<string> {
  const found = new Set<string>();
  const walk = (node: unknown, depth: number): void => {
    if (depth > 8 || node === null || node === undefined) return;
    if (typeof node === "string") {
      if (looksLikeAddress(node)) found.add(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry, depth + 1);
      return;
    }
    if (typeof node === "object") {
      for (const value of Object.values(node)) walk(value, depth + 1);
    }
  };
  walk(payload, 0);
  return found;
}

function looksLikeAddress(value: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return true;
  return value.includes(":") && /^[0-9a-fA-F:]+$/.test(value);
}

/** IPv4 keeps two octets, IPv6 its first two groups: enough to compare networks, not to identify. */
export function truncate(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  if (address.includes(":")) {
    const groups = address.split(":").slice(0, 2);
    return `${groups.join(":")}::/32`;
  }
  const octets = address.split(".");
  if (octets.length !== 4) return undefined;
  return `${octets[0]}.${octets[1]}.0.0/16`;
}
