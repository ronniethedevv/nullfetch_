import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CHARGED_HEADER,
  GATE_ERROR_HELP,
  NullFetchClientError,
  isGateErrorCode,
  isLoopbackHost,
} from "@nullfetch/client";
import type { NullFetchClient } from "@nullfetch/client";
// File by file rather than through `@nullfetch/gate`, whose index loads the Zama SDK. Nothing here
// decrypts anything.
import { PayloadTooLarge, readRawBody, sendJson, sendResponse } from "@nullfetch/gate/src/adapter.ts";
import { createLinkRewriter } from "@nullfetch/gate/src/links.ts";
import { HOP_BY_HOP } from "@nullfetch/gate/src/upstream.ts";

/** Held in memory to be hashed. A gate has a limit of its own, and it is usually far lower. */
const MAX_BODY_BYTES = 64 * 1_048_576;

/**
 * Headers that stay on this machine.
 *
 * A tool pointed here still believes it is talking to the service it was written for, and sends the
 * key it has for that service. The seller is someone else, and is paid through the session.
 */
const OWN_CREDENTIALS: ReadonlySet<string> = new Set([
  "api-key",
  "authorization",
  "cookie",
  "x-api-key",
  "x-goog-api-key",
]);

export interface HelperOptions {
  /** Signs, and knows the one seller it signs for. */
  client: NullFetchClient;
  /** The address this is reached at, such as `http://127.0.0.1:8402`. */
  origin: string;
  /** Called once for every request that was sent on, when the seller's answer starts. */
  onCall?: (call: Call) => void;
}

export interface Call {
  method: string;
  path: string;
  status: number;
  /** What it cost, as a multiple of the listing's price, 0 when it was free. Undefined when the gate refused it. */
  units: number | undefined;
}

/**
 * Answers a tool on this machine by asking the seller, with each request signed on the way.
 *
 * The tool needs nothing but a different address. The session key stays in this process, and so does
 * the limit on what it can do: it reaches one seller, and spends what the buyer set aside.
 *
 * Anything that can open a connection to this port can spend from the session, so it is only for
 * programs on the same machine. A web page is one of those in all but name, which is what `refusal`
 * is about.
 */
export function createHelper(options: HelperOptions): (request: IncomingMessage, response: ServerResponse) => void {
  const { client, origin } = options;
  const links = createLinkRewriter({ from: client.origin, to: origin, bodyPath: () => true });

  return (request, response) => {
    const refused = refusal(request);
    if (refused !== undefined) sendJson(response, refused.status, { error: refused.error, message: refused.message });
    else void forward(request, response);
  };

  async function forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const gone = new AbortController();
    response.on("close", () => gone.abort());
    try {
      const url = `${client.origin}${request.url ?? "/"}`;
      const method = request.method ?? "GET";
      const body = await readRawBody(request, MAX_BODY_BYTES);
      const answer = await client.fetch(url, {
        method,
        headers: forwarded(request),
        ...(body.byteLength === 0 ? {} : { body }),
        signal: gone.signal,
      });

      // The gate's own free pages carry no price. Neither do its refusals, which are never a success.
      const charged = answer.headers.get(CHARGED_HEADER) ?? (answer.ok ? "0" : undefined);
      const path = (request.url ?? "/").split("?", 1)[0] ?? "/";
      options.onCall?.({
        method,
        path,
        status: answer.status,
        units: charged === undefined ? undefined : Number(charged),
      });
      await sendResponse(links.answer(await explained(answer), url), response);
    } catch (error) {
      fail(response, error);
    }
  }
}

interface Refusal {
  status: number;
  error: string;
  message: string;
}

/**
 * Whether to turn a request away before anything is signed.
 *
 * Any page open in a browser on this machine can send requests to a port on it, and each one would
 * be paid for. The page could not read the answer, but the money would be gone. A browser says where
 * a request came from, and a page cannot change what it says, so those are refused. The host check is
 * for the page that has its own domain name pointed at this machine, which the browser would take
 * for a request to itself.
 */
function refusal(request: IncomingMessage): Refusal | undefined {
  const { host, origin, "sec-fetch-site": site } = request.headers;
  if (!isLocal(host)) {
    return { status: 403, error: "wrong_host", message: "This only answers at 127.0.0.1 or localhost." };
  }
  if (origin !== undefined || (site !== undefined && site !== "none")) {
    return {
      status: 403,
      error: "browser_refused",
      message: "This came from a web page. Any page could spend from the session that way, so none can.",
    };
  }
  if (request.url?.startsWith("/") !== true) {
    return {
      status: 400,
      error: "not_a_proxy",
      message: "Use this address in place of the seller's. It is not a proxy setting.",
    };
  }
  return undefined;
}

function isLocal(host: string | undefined): boolean {
  if (host === undefined || !URL.canParse(`http://${host}`)) return false;
  return isLoopbackHost(new URL(`http://${host}`).hostname);
}

function forwarded(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || OWN_CREDENTIALS.has(name)) continue;
    // Signed for afresh on every request. The client refuses to be given its own headers.
    if (name.startsWith("x-nf-")) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

/** A refusal by the gate is a bare code. Whoever reads it here is told what to do about it. */
async function explained(answer: Response): Promise<Response> {
  if (answer.status < 400 || answer.headers.has(CHARGED_HEADER)) return answer;
  const { status, headers } = answer;
  const bytes = await answer.arrayBuffer();
  const code = errorCode(bytes);
  if (!isGateErrorCode(code)) return new Response(bytes, { status, headers });
  return Response.json({ error: code, message: GATE_ERROR_HELP[code] }, { status });
}

function errorCode(bytes: ArrayBuffer): unknown {
  try {
    return (JSON.parse(new TextDecoder().decode(bytes)) as { error?: unknown } | null)?.error;
  } catch {
    return undefined;
  }
}

function fail(response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  if (error instanceof PayloadTooLarge) {
    sendJson(response, error.status, { error: "payload_too_large", message: error.message });
    return;
  }
  if (error instanceof NullFetchClientError) {
    sendJson(response, 400, { error: error.code, message: error.message });
    return;
  }
  // Read by some SDKs, which otherwise send a failed call again by themselves. This one may have been
  // paid for already.
  response.setHeader("x-should-retry", "false");
  sendJson(response, 502, {
    error: "seller_unreachable",
    message:
      "The seller did not answer. The call may still have reached it and been charged, so it was not sent again. Check before you repeat it.",
  });
}
