import { isDecoded } from "./encoding.ts";

/**
 * Turns links to one address into links to another, in headers and in JSON bodies.
 *
 * An API that writes its own full address into its answers, as in the `next` of a paged list, sends
 * its caller around whatever was in front of it. The gate turns those into its own address, and the
 * buyer's helper turns the gate's into the helper's.
 */
export interface LinkRewriterOptions {
  /** The address links carry now, with a base path if the API has one. */
  from: string;
  /** The bare origin they should carry instead. */
  to: string;
  /**
   * Whether a link in a body should be changed, by its path once the base is off. A body can mention
   * any page on the same host, and changing one that is not served would break a link that works.
   * Bodies are left alone when this is absent. Links in headers are always changed.
   */
  bodyPath?: (path: string) => boolean;
}

export interface LinkRewriter {
  /** The same answer with its links changed. `asked` is the address it came from. */
  answer(response: Response, asked: string): Response;
  /** A header's value with its links changed. `base` is what a relative one is relative to. */
  header(name: string, value: string, base: string): string;
  /** The body with its links changed, passed on as it arrives. */
  body(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array>;
}

const LINK_HEADERS = ["content-location", "link", "location"];

/** Longer than any link an API would write. Bytes past it are let go rather than held. */
const MAX_HELD = 8_192;

export function createLinkRewriter(options: LinkRewriterOptions): LinkRewriter {
  const from = new URL(options.from);
  const to = new URL(options.to);
  const root = from.pathname.replace(/\/+$/, "");
  const inBody = options.bodyPath;
  // An API with a base path that is told its public host writes that host, and its own base after it.
  const hosts = (root === "" ? [from.host] : [from.host, to.host]).map((host) => host.replace(/[.[\]]/g, "\\$&"));
  const pattern = new RegExp(
    `https?:(?<slash>\\\\?/)\\k<slash>(?:${hosts.join("|")})((?:\\\\?/|[^\\s"'<>\\\\?#])*)`,
    "gi",
  );

  /** The path once the base is off, or undefined when it is not under the base. */
  function under(path: string): string | undefined {
    if (path === root || path === "") return root === path ? "/" : undefined;
    return path.startsWith(`${root}/`) ? path.slice(root.length) : undefined;
  }

  /** The host is compared without the scheme: an API behind a proxy often writes http for https. */
  function address(url: URL): string | undefined {
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.host !== from.host && url.host !== to.host) return undefined;
    // Outside the base, a link to a public host still works as it is. One to an address inside the
    // seller's network works for nobody and says where the API is, so it becomes the gate's as well:
    // that is right for an API behind something that takes the base off before it.
    const path = under(url.pathname) ?? (url.host === to.host || isInternal(url) ? url.pathname : undefined);
    return path === undefined ? undefined : `${options.to}${path}${url.search}${url.hash}`;
  }

  /** One written without a host is left as it is, unless it names the base, which the gate does not have. */
  function link(value: string, base: string): string {
    if (!URL.canParse(value, base)) return value;
    const url = new URL(value, base);
    if (/^\/(?!\/)/.test(value) && under(url.pathname) === undefined) return value;
    return address(url) ?? value;
  }

  /** In JSON a slash may be written `\/`, and what comes back is written the way it was found. */
  function text(value: string): string {
    return value.replace(pattern, (whole, slash: string, raw: string) => {
      const path = raw.replaceAll("\\/", "/");
      // `https://api.example.com` is also the start of `https://api.example.community/`.
      if (path !== "" && !path.startsWith("/")) return whole;
      const rest = under(path);
      if (rest === undefined || inBody?.(rest) !== true) return whole;
      const changed = `${options.to}${path === root ? "" : rest}`;
      return slash === "/" ? changed : changed.replaceAll("/", "\\/");
    });
  }

  const rewriter: LinkRewriter = {
    answer(response, asked) {
      const headers = new Headers(response.headers);
      for (const name of LINK_HEADERS) {
        const value = headers.get(name);
        if (value !== null) headers.set(name, rewriter.header(name, value, asked));
      }
      let body: ReadableStream<Uint8Array> | null = response.body;
      if (body !== null && inBody !== undefined && hasRewritableBody(response)) {
        headers.delete("content-length");
        // Where a byte is has changed, so carrying on from one would join two different documents. The
        // `etag` stays as it is: an update that says "if it is still this one" has to match exactly.
        headers.delete("accept-ranges");
        body = rewriter.body(body);
      }
      const { status, statusText } = response;
      return new Response(body as unknown as BodyInit | null, { status, statusText, headers });
    },
    header(name, value, base) {
      if (name !== "link") return link(value, base);
      return value.replace(/<([^>]*)>/g, (_whole, target: string) => `<${link(target, base)}>`);
    },
    body(body) {
      let held = "";
      return body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            // One character a byte, so a chunk that ends partway through a character is no trouble
            // and everything that is not a link comes out as it went in.
            const all = held + Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("latin1");
            // A link cannot contain any of these, so none is still unfinished before the last one.
            const end = Math.max(...['"', " ", "\n", "'", "<", ">"].map((mark) => all.lastIndexOf(mark))) + 1;
            const cut = all.length - end > MAX_HELD ? all.length : end;
            held = all.slice(cut);
            if (cut > 0) controller.enqueue(Buffer.from(text(all.slice(0, cut)), "latin1"));
          },
          flush(controller) {
            if (held.length > 0) controller.enqueue(Buffer.from(text(held), "latin1"));
          },
        }),
      );
    },
  };
  return rewriter;
}

/** Whether an answer's body can be changed without making something else about it untrue. */
export function hasRewritableBody(response: Response): boolean {
  if (response.body === null || response.status === 206) return false;
  if (response.headers.has("content-encoding") && !isDecoded(response.headers)) return false;
  if (["content-digest", "repr-digest", "digest", "content-md5", "signature"].some((n) => response.headers.has(n))) {
    return false;
  }
  return /^application\/([\w.-]+\+)?json\s*(;|$)/i.test(response.headers.get("content-type") ?? "");
}

/** Whether an address is one that only means something inside a network. */
function isInternal({ hostname }: URL): boolean {
  if (hostname.startsWith("[")) return /^\[(::1?\]|f[cd]|fe[89ab])/.test(hostname);
  if (/^\d+(\.\d+){3}$/.test(hostname)) {
    return /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(
      hostname,
    );
  }
  return !hostname.includes(".") || /\.(internal|local|localhost|lan|home\.arpa)$/.test(hostname);
}
