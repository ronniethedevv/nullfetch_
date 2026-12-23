import { GateStartupError } from "./errors.ts";
import { createLinkRewriter } from "./links.ts";
import type { SessionRecord } from "./sessions.ts";
import type { IncomingRequest } from "./verify.ts";

/**
 * How a verified request finds its address on the seller's API.
 *
 * - `path`: the signed path and query are kept, on top of `upstreamUrl`. This is what an API with
 *   more than one route needs, and it is the default.
 * - `fixed`: every request goes to exactly `upstreamUrl`. For a single endpoint whose address is
 *   not the public one, such as a JSON-RPC provider with a key in its path.
 */
export type ForwardMode = "path" | "fixed";

export interface UpstreamOptions {
  upstreamUrl: string;
  publicOrigin: string;
  forward: ForwardMode;
  /** Set on every upstream request, over anything the caller sent. The seller's own API key goes here. */
  headers?: Readonly<Record<string, string>>;
  /** Tell the API which session is calling and which address opened it. Off unless the seller asks. */
  identifyBuyer?: boolean;
  /** Which links in an answer's body become the gate's own, by path. None when absent. */
  linkedPath?: (path: string) => boolean;
}

export interface Upstream {
  /** Where a request for this signed path goes. */
  address(path: string): string;
  request(incoming: IncomingRequest, session: SessionRecord): RequestInit;
  /** The API's answer as the buyer should see it. Throws when it is one the buyer could not use. */
  answer(response: Response, incoming: IncomingRequest, path: string): UpstreamAnswer;
}

export interface UpstreamAnswer {
  answer: Response;
  /** For a redirect that comes back through the gate, the path it leads to. */
  leadsTo: string | undefined;
}

/** The names the API sees with `identifyBuyer`. Both are already public on chain. */
export const SESSION_HEADER = "x-nf-session";
export const BUYER_HEADER = "x-nf-buyer";

/**
 * Headers that belong to one connection, or to the message framing, and never cross a proxy.
 *
 * `expect` is here because `fetch` refuses to send it. Without that, a client that asks for
 * `100-continue` before a large body, as curl does, would be told the API was down.
 */
export const HOP_BY_HOP: ReadonlySet<string> = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Headers that name the caller's network address.
 *
 * Dropped for two reasons. An API usually trusts these from the proxy in front of it, so passing on
 * what a caller wrote would let any buyer claim to be an internal address. And the seller's API has
 * no use for the address of someone the gate has already verified by signature.
 */
const ADDRESS_HEADERS: ReadonlySet<string> = new Set([
  "cf-connecting-ip",
  "cf-connecting-ipv6",
  "fastly-client-ip",
  "fly-client-ip",
  "forwarded",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "x-real-ip",
]);

/**
 * Headers that make some servers act on a different path or method than the one in the request line.
 *
 * The signature and the route list both cover the request line, so an API that honoured one of these
 * would serve something the seller never put up for sale.
 */
const REROUTING_HEADERS: ReadonlySet<string> = new Set([
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
  "x-original-url",
  "x-rewrite-url",
]);

export function createUpstream(options: UpstreamOptions): Upstream {
  const base = parseUpstream(options);
  const own = parseOwnHeaders(options.headers ?? {});
  const root = `${base.origin}${base.pathname.replace(/\/+$/, "")}`;
  const publicUrl = new URL(options.publicOrigin);
  const links = createLinkRewriter({
    from: root,
    to: options.publicOrigin,
    ...(options.linkedPath === undefined ? {} : { bodyPath: options.linkedPath }),
  });

  return {
    // Joined as text, not with `new URL(path, base)`, where a path that begins with two slashes
    // is read as a host and would send the request, and the seller's key with it, somewhere else.
    address: (path) => (options.forward === "fixed" ? options.upstreamUrl : `${root}${path}`),

    request(incoming, session) {
      const headers = new Headers();
      for (const [name, value] of incoming.headers) {
        if (!isForwarded(name)) continue;
        headers.append(name, value);
      }

      if (options.forward === "path") {
        // From this gate's own settings, never from the caller. An API that builds links, or that
        // redirects anything it believes arrived over plain http, reads these.
        headers.set("x-forwarded-host", publicUrl.host);
        headers.set("x-forwarded-proto", publicUrl.protocol.replace(":", ""));
      }
      // A compressed answer would have to be decoded before anything could be checked against it.
      headers.set("accept-encoding", "identity");
      if (options.identifyBuyer === true) {
        // From the session the signature was checked against. What a caller sends under any `x-nf-`
        // name was dropped above, so an API can take these as true.
        headers.set(SESSION_HEADER, session.sessionId.toString(10));
        headers.set(BUYER_HEADER, session.buyer);
      }
      for (const [name, value] of own) headers.set(name, value);

      // Never followed here. A redirected POST becomes a GET with no body, and the seller's key would
      // go wherever the API pointed. From an API it is passed on, with its address turned into the
      // gate's. From a fixed address it is refused, because that address often has a key in it.
      const redirect = options.forward === "fixed" ? "error" : "manual";
      const init: RequestInit = { method: incoming.method, headers, redirect };
      if (incoming.body !== undefined && incoming.body.byteLength > 0) {
        init.body = incoming.body as unknown as BodyInit;
      }
      return init;
    },

    answer(response, incoming, path) {
      const headers = new Headers();
      // The gate's own names, so an API cannot answer for the gate about what a call cost.
      for (const [name, value] of response.headers) if (!name.startsWith("x-nf-")) headers.append(name, value);
      const { status, statusText } = response;
      const plain = new Response(response.body, { status, statusText, headers });
      if (options.forward === "fixed") return { answer: plain, leadsTo: undefined };

      const asked = `${root}${path}`;
      const location = REDIRECTS.has(status) ? headers.get("location") : null;
      if (location !== null) refuseLoop(location, asked, incoming.method, status);

      const answer = links.answer(plain, asked);
      return { answer, leadsTo: location === null ? undefined : pathAtGate(answer.headers.get("location")) };
    },
  };

  function pathAtGate(location: string | null): string | undefined {
    if (location === null || !URL.canParse(location)) return undefined;
    const url = new URL(location);
    return url.origin === options.publicOrigin ? `${url.pathname}${url.search}` : undefined;
  }

  /**
   * An API that wants https, reached over http, redirects every request to the same path. Turned into
   * the gate's address that is the address just asked for, and a buyer following it would pay for
   * each trip round.
   */
  function refuseLoop(location: string, asked: string, method: string, status: number): void {
    let target: URL;
    try {
      target = new URL(location, asked);
    } catch {
      return;
    }
    const here = new URL(asked);
    if (target.host !== here.host || target.pathname !== here.pathname || target.search !== here.search) return;
    const keepsMethod = status === 307 || status === 308 || method === "GET" || method === "HEAD";
    if (keepsMethod || target.protocol !== here.protocol) {
      throw new Error("The API redirected a request to the address it was already at.");
    }
  }
}

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function isForwarded(header: string): boolean {
  // Many frameworks read `x_real_ip` and `x-real-ip` as one header, so they are one header here.
  const name = header.toLowerCase().replaceAll("_", "-");
  if (HOP_BY_HOP.has(name) || ADDRESS_HEADERS.has(name) || REROUTING_HEADERS.has(name)) return false;
  if (name.startsWith("x-forwarded-")) return false;
  // The NF-REQ-1 headers are for the gate. Forwarding them would hand the upstream a signature it has
  // no use for and might log, and would let a caller write what `identifyBuyer` promises is checked.
  return !name.startsWith("x-nf-");
}

/** No message here quotes the address: an RPC provider's URL often has a key in its path. */
function parseUpstream(options: UpstreamOptions): URL {
  let url: URL;
  try {
    url = new URL(options.upstreamUrl);
  } catch {
    throw new GateStartupError("upstreamUrl is not a URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new GateStartupError("upstreamUrl must be an http or https URL.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new GateStartupError(
      "upstreamUrl carries a username or password, which fetch refuses to send. Set an authorization header with upstreamHeaders instead.",
    );
  }
  if (options.forward === "fixed") return url;

  if (url.search !== "" || url.hash !== "") {
    throw new GateStartupError(
      "upstreamUrl has a query or a fragment, and the caller's path is added after it. Give the API's base address only.",
    );
  }
  if (url.origin === options.publicOrigin) {
    throw new GateStartupError(
      "upstreamUrl is the gate's own public address, so it would call itself. Point it at the address the API listens on.",
    );
  }
  return url;
}

/** The names are checked and may be quoted. The values are the seller's credentials and are not. */
function parseOwnHeaders(headers: Readonly<Record<string, string>>): [string, string][] {
  return Object.entries(headers).map(([name, value]) => {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower.startsWith("x-nf-")) {
      throw new GateStartupError(`upstreamHeaders cannot set ${lower}: the gate manages that header itself.`);
    }
    try {
      new Headers([[lower, value]]);
    } catch {
      throw new GateStartupError(
        `upstreamHeaders has a name or a value that cannot be sent as a header, at "${lower}".`,
      );
    }
    return [lower, value];
  });
}
