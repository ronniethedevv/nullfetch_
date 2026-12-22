/**
 * Reading the source address a request arrived from.
 *
 * Only `GET /nf/whoami` uses this, and only to echo the caller's own address back: the Routing
 * Report needs the seller's view of where a request came from, otherwise "routed" rests on the
 * agent's word alone. Nothing else in the demo seller may call it. Sessions are not keyed on an
 * address, and no address is logged or stored, because many agents share a handful of Nym exit
 * addresses and a rate limit or a log keyed on one would both punish and identify them.
 *
 * Behind a platform proxy the caller's address is a specific entry in `x-forwarded-for`, not the
 * leftmost one, which the caller can set to anything. Counting from the right by a configured
 * number of trusted hops is the only reading that cannot be spoofed, and the number depends on the
 * host, so it is configuration rather than a constant (R11).
 */

export interface ClientAddressOptions {
  /**
   * How many proxies the host puts in front of this app. 0 means none: the socket address is the
   * caller's and `x-forwarded-for` is ignored entirely.
   */
  trustedHops: number;
  /** A host-specific header that carries the caller's address on its own, if the host has one. */
  trustedHeader?: string;
}

/**
 * The address the caller connected from, or undefined when the headers cannot support the
 * configured hop count.
 *
 * Undefined is a real answer, not an error: the Routing Report records `unknown` rather than
 * guessing, because a guessed address in a report is worse than an absent one.
 */
export function readClientAddress(
  headers: Headers,
  socketAddress: string | undefined,
  options: ClientAddressOptions,
): string | undefined {
  // Only behind a proxy, and only the rightmost value. Taking the leftmost let the caller write
  // the header themselves and dictate the answer, and this answer is half of the browser Routing
  // Report: a caller who could set it could make an unrouted run report as routed, which is the
  // one claim in this project that has to be trustworthy. A host that sets this header sets one
  // value, so more than one means someone else wrote the others.
  if (options.trustedHeader !== undefined && options.trustedHops > 0) {
    const direct = headers.get(options.trustedHeader);
    const entries = direct?.split(",").map((entry) => entry.trim()) ?? [];
    const last = entries.at(-1);
    if (entries.length === 1 && last !== undefined && last.length > 0) return normalize(last);
  }

  if (options.trustedHops <= 0) return socketAddress === undefined ? undefined : normalize(socketAddress);

  const forwarded = headers.get("x-forwarded-for");
  if (forwarded === null) return undefined;
  const hops = forwarded
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  // Each proxy appends the address it received the connection from, so with N trusted proxies in
  // front the caller is the Nth entry counting from the right: the outermost proxy wrote it, and
  // everything to its left is whatever the caller sent. Too few entries means the header did not
  // come through the proxies the configuration describes, so no entry in it can be trusted.
  const index = hops.length - options.trustedHops;
  const address = index >= 0 ? hops[index] : undefined;
  return address === undefined ? undefined : normalize(address);
}

/** IPv4-mapped IPv6 and bracketed forms, reduced to one spelling so comparisons mean something. */
function normalize(address: string): string {
  let value = address;
  if (value.startsWith("[")) {
    const close = value.indexOf("]");
    if (close > 0) value = value.slice(1, close);
  }
  if (value.toLowerCase().startsWith("::ffff:")) value = value.slice(7);
  return value;
}

/**
 * An address reduced to what a report may carry.
 *
 * The Routing Report is uploaded as a workflow artifact, so it must not hold anyone's address in
 * full: IPv4 keeps two octets, IPv6 keeps its first two groups. That is enough to see that two
 * legs came from different networks and not enough to identify a person.
 */
export function truncateAddress(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  if (address.includes(":")) {
    const groups = address.split(":").slice(0, 2);
    return `${groups.join(":")}::/32`;
  }
  const octets = address.split(".");
  if (octets.length !== 4) return undefined;
  return `${octets[0]}.${octets[1]}.0.0/16`;
}
