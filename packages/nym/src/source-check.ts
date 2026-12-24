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

/**
 * How long one echo service gets.
 *
 * On a line the tunnel was filling up, one answered after about 10 seconds, and on a slightly slower one all three
 * failed after 27 seconds each. This keeps the first and shortens the second.
 */
export const ECHO_TIMEOUT_MS = 20_000;

/** Marked unstable by Nym, so a failed lookup is `unknown`, never a failed check. */
export const EXIT_SET_URL = "https://validator.nymtech.net/api/v1/unstable/nym-nodes/skimmed/exit-gateways/active";

/**
 * Every published node, not only the active exit gateways.
 *
 * Both lists are needed because the narrow one is not the whole truth about where a routed call
 * comes out. A run on 2026-12-23 left from an address in `137.74.0.0/16`, which holds no active
 * exit gateway at all and two published nodes, `137.74.171.139` and `137.74.171.154`. Checking only
 * the exit set called that "not a Nym address", which is a stronger thing to say than the evidence
 * supports and is not what happened.
 *
 * Same host as the exit set, so this adds no destination to the direct-flow allowlist.
 */
export const NODE_SET_URL = "https://validator.nymtech.net/api/v1/unstable/nym-nodes/skimmed";

/**
 * What the published lists say about the address a routed call came out of.
 *
 * Three findings and an absence, rather than a boolean, because "in the active exit set" and "a
 * published node that is not in that set" are different facts and only one of them is weak
 * evidence. Collapsing them loses the distinction in the direction that overstates a failure.
 */
export type NymSourceRole =
  /** In Nym's published set of active exit gateways. The strongest of these findings. */
  | "active-exit-gateway"
  /** A published Nym node, but not in the active exit-gateway subset. */
  | "published-node"
  /** In neither list. The only one of the three that fails a run. */
  | "not-published"
  /** Neither list could be read, so nothing is established either way. */
  | "unknown";

export interface SourceCheck {
  /** Which echo service answered, or undefined when none did. */
  service?: string;
  /** The whole point of the check: the two legs left from different addresses. */
  routedSourceDiffersFromDirect: boolean;
  /** What Nym's published lists say about the routed address. */
  routedSourceRole: NymSourceRole;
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
  /** Fetches Nym's full node set, for the case the address is published but not as an exit. */
  nodeSetUrl?: string;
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
      routedSourceRole: await classifyNymSource(direct, routedAddress, {
        exitSetUrl: options.exitSetUrl ?? EXIT_SET_URL,
        nodeSetUrl: options.nodeSetUrl ?? NODE_SET_URL,
      }),
    };
    const directShort = truncate(directAddress);
    const routedShort = truncate(routedAddress);
    if (directShort !== undefined) check.directSource = directShort;
    if (routedShort !== undefined) check.routedSource = routedShort;
    return check;
  }

  return {
    routedSourceDiffersFromDirect: false,
    routedSourceRole: "unknown",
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
export async function readEchoAddress(
  fetchFn: typeof globalThis.fetch,
  service: string,
  timeoutMs = ECHO_TIMEOUT_MS,
): Promise<string | undefined> {
  return echo(fetchFn, service, AbortSignal.timeout(timeoutMs));
}

async function echo(
  fetchFn: typeof globalThis.fetch,
  service: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const response = await fetchFn(service, {
      headers: { accept: "text/plain" },
      redirect: "error",
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) return undefined;
    const text = (await response.text()).trim();
    return text.length === 0 || text.length > 64 ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * Where the routed address sits in Nym's published lists.
 *
 * The exit set is asked first, because membership of it is the strongest finding and the one worth
 * reporting when it holds. The full node set is asked only when the exit set does not have the
 * address, so the common path still costs one request.
 *
 * A list that cannot be read, or that comes back empty, makes the answer `unknown` rather than
 * `not-published`: these endpoints are Nym's and are marked unstable, and a shape change that
 * emptied the walk would otherwise read as "this address is not a Nym node", which is the one
 * answer here that fails a run.
 */
export async function classifyNymSource(
  fetchFn: typeof globalThis.fetch,
  address: string,
  urls: { exitSetUrl?: string; nodeSetUrl?: string } = {},
): Promise<NymSourceRole> {
  const exits = await addressSet(fetchFn, urls.exitSetUrl ?? EXIT_SET_URL);
  if (exits?.has(address) === true) return "active-exit-gateway";

  const nodes = await addressSet(fetchFn, urls.nodeSetUrl ?? NODE_SET_URL);
  if (nodes?.has(address) === true) return "published-node";

  // Only once both lists were read and neither holds it can the address be called unpublished.
  if (exits === undefined || nodes === undefined) return "unknown";
  return "not-published";
}

/** One list, as a set of addresses, or undefined when it could not be read or held none. */
async function addressSet(fetchFn: typeof globalThis.fetch, url: string): Promise<Set<string> | undefined> {
  try {
    const response = await fetchFn(url, { headers: { accept: "application/json" } });
    if (!response.ok) return undefined;
    const addresses = collectAddresses((await response.json()) as unknown);
    return addresses.size === 0 ? undefined : addresses;
  } catch {
    return undefined;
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
