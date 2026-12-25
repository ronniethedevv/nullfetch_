import type { Address } from "viem";
import { GateStartupError } from "./errors.ts";
import { createLinkRewriter } from "./links.ts";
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

/** Who is paying for a call. No session when it is paid for by itself. */
export interface Caller {
  buyer: Address;
  sessionId?: bigint;
}

export interface Upstream {
  /** Where a request for this signed path goes. */
  address(path: string): string;
  request(incoming: IncomingRequest, caller: Caller): RequestInit;
  /** The API's answer as the buyer should see it. Throws when it is one the buyer could not use. */
  answer(response: Response, incoming: IncomingRequest, path: string): UpstreamAnswer;
}

export interface UpstreamAnswer {
  answer: Response;
  /**
   * For a redirect that sends the same request to another path at the gate, that path. A POST that is
   * answered "now fetch this" is not one: the work was done, and what follows is a second request.
   */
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
 *
 * Every host has its own name for it, so this goes by how the names end: `cf-connecting-ip`,
 * `true-client-ip`, `x-azure-clientip`, `x-remote-addr`, `x-vercel-forwarded-for`. `remote-user` is
 * trusted in the same way and for the same reason: a proxy that did the signing in wrote it.
 */
const PROXY_HEADER = /(^|-)((client|socket)?ip|ipv6|addr|forwarded-for|forwarded|via|viewer-address|remote-user)$/;

/**
 * Headers that make some servers act on a different path, method or host than the request's own.
 *
 * The signature and the route list both cover the request line, so an API that honoured one of these
 * would serve something the seller never put up for sale.
 */
const REROUTING_HEADER = /^x-(original|rewrite|forwarded|envoy)-|^x-(http-)?method(-override)?$|^x-host$/;

export function createUpstream(options: UpstreamOptions): Upstream {
  const base = parseUpstream(options);
  const own = parseOwnHeaders(options.headers ?? {});
  // Compared the way a server that turns every header into a variable would, or a buyer could add
  // their own `api-key` to a seller's `api_key`.
  const ownNames = new Set(own.map(([name]) => folded(name)));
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

    request(incoming, caller) {
      const headers = new Headers();
      for (const [name, value] of incoming.headers) {
        if (!isForwarded(name) || ownNames.has(folded(name))) continue;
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
        // From what the signature was checked against. What a caller sends under any `x-nf-` name was
        // dropped above, so an API can take these as true.
        if (caller.sessionId !== undefined) headers.set(SESSION_HEADER, caller.sessionId.toString(10));
        headers.set(BUYER_HEADER, caller.buyer);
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
      // "Not this connection." It was not acted on, and `fetch` at the buyer's end would send the
      // signed request a second time by itself on seeing one.
      if (response.status === 421) throw new Error("The API answered 421 Misdirected Request.");
      const headers = new Headers();
      // The gate's own names, so an API cannot answer for the gate about what a call cost.
      for (const [name, value] of response.headers) if (!name.startsWith("x-nf-")) headers.append(name, value);
      const { status, statusText } = response;
      const plain = new Response(response.body, { status, statusText, headers });
      if (options.forward === "fixed") return { answer: plain, leadsTo: undefined };

      const answer = links.answer(plain, `${root}${path}`);
      const written = REDIRECTS.has(status) ? headers.get("location") : null;
      if (written === null) return { answer, leadsTo: undefined };

      // Where a caller will really go, which is worked out from the gate's address and not the API's.
      const here = new URL(`${options.publicOrigin}${path}`);
      const next = resolve(answer.headers.get("location") ?? "", here);
      if (next?.origin !== here.origin) return { answer, leadsTo: undefined };
      const keepsMethod = status === 307 || status === 308 || incoming.method === "GET" || incoming.method === "HEAD";
      if (next.pathname === here.pathname && next.search === here.search) {
        // An API that wants https, reached over http, sends every request back to the same path, and a
        // caller would go round until it gave up.
        const other = resolve(written, new URL(root));
        const wantsHttps = other?.host === base.host && other.protocol !== base.protocol;
        if (keepsMethod || wantsHttps) {
          throw new Error("The API redirected a request to the address it was already at.");
        }
      }
      return { answer, leadsTo: keepsMethod ? `${next.pathname}${next.search}` : undefined };
    },
  };
}

function resolve(address: string, from: URL): URL | undefined {
  return URL.canParse(address, from) ? new URL(address, from) : undefined;
}

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Many servers read `x_real_ip`, `x.real.ip` and `x-real-ip` as one header. */
function folded(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "-");
}

function isForwarded(name: string): boolean {
  // Only names in the usual form. Every check below is by name, and any other form is a way to write
  // a name that passes them and arrives as one that would not.
  if (!/^[a-z0-9-]+$/.test(name)) return false;
  if (HOP_BY_HOP.has(name) || PROXY_HEADER.test(name) || REROUTING_HEADER.test(name)) return false;
  // The NF-REQ-1 headers are for the gate. Forwarding them would hand the upstream a signature it has
  // no use for and might log, and would let a caller write what `identifyBuyer` promises is checked. A
  // payment is for the gate as well, and good until it has been collected.
  return !name.startsWith("x-nf-") && name !== "payment-signature";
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
