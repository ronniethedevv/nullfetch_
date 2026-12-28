import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CHARGED_HEADER,
  GATE_ERROR_HELP,
  NullFetchClientError,
  isCredentialHeader,
  isGateErrorCode,
  isLoopbackHost,
  unitsCharged,
} from "@nullfetch/client";
import type { NullFetchClient } from "@nullfetch/client";
// File by file rather than through `@nullfetch/gate`, whose index loads the Zama SDK. Nothing here
// decrypts anything.
import { PayloadTooLarge, readRawBody, sendJson, sendResponse } from "@nullfetch/gate/src/adapter.ts";
import { createLinkRewriter } from "@nullfetch/gate/src/links.ts";
import { HOP_BY_HOP } from "@nullfetch/gate/src/upstream.ts";
import { NymError } from "@nullfetch/nym/src/errors.ts";
import { OverLimit } from "./limits.ts";

/** Held in memory to be hashed. A gate has a limit of its own, and it is usually far lower. */
const MAX_BODY_BYTES = 64 * 1_048_576;

/** More than any refusal the gate writes. */
const REFUSAL_BYTES = 4_096;

export interface HelperOptions {
  /** Signs, and knows the one seller it signs for. */
  client: NullFetchClient;
  /** The address this is reached at, such as `http://127.0.0.1:8402`. */
  origin: string;
  /**
   * Gets a free answer from the seller before each paid call goes there. Given when the client sends through the Nym
   * mixnet, where the first request to a host is slow and the one most likely to be lost.
   */
  openWay?: (() => Promise<void>) | undefined;
  /**
   * Holds each call against the buyer's own limits before it is signed, and throws `OverLimit` to stop it. What it
   * gives back is told what the call cost, once that is known.
   */
  hold?: (call: { method: string; path: string }) => Promise<(units: number) => Promise<void>>;
  /**
   * Called once for every request that was sent on, when the seller's answer starts or it is clear that none will,
   * and for every one that a limit held back or that found no way through the mixnet.
   */
  onCall?: (call: Call) => void;
  /** Called the first time a header of each name is kept back. Never given the value. */
  onKeptBack?: (header: string) => void;
}

export interface Call {
  method: string;
  path: string;
  /** Undefined when there was no answer. */
  status: number | undefined;
  /**
   * What it cost, as a multiple of the listing's price, 0 when it was free. A refusal by the gate costs nothing.
   * When it is unclear, nothing said what the call cost and it may have been charged. One that was held or unsent never
   * left.
   */
  units: number | "refused" | "unclear" | "held" | "unsent";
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
  const keptBack = new Set<string>();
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
      const path = (request.url ?? "/").split("?", 1)[0] ?? "/";
      const body = await readRawBody(request, MAX_BODY_BYTES);
      await options.openWay?.().catch((error: unknown) => {
        options.onCall?.({ method, path, status: undefined, units: "unsent" });
        throw new Unsent(error);
      });
      const settle = await options.hold?.({ method, path: request.url ?? "/" }).catch((error: unknown) => {
        if (error instanceof OverLimit) options.onCall?.({ method, path, status: undefined, units: "held" });
        throw error;
      });
      const { answer, refused } = await client
        .fetch(url, {
          method,
          headers: forwarded(request, (header) => {
            if (keptBack.has(header) || keptBack.size >= 100) return;
            keptBack.add(header);
            options.onKeptBack?.(header);
          }),
          ...(body.byteLength === 0 ? {} : { body }),
          signal: gone.signal,
        })
        .then(explained)
        .catch(async (error: unknown) => {
          // The client throws its own error before anything is sent.
          if (error instanceof NullFetchClientError) await settle?.(0);
          else options.onCall?.({ method, path, status: undefined, units: "unclear" });
          throw error;
        });

      const units = refused ? "refused" : (unitsCharged(answer, path) ?? "unclear");
      if (units !== "unclear") await settle?.(units === "refused" ? 0 : units);
      options.onCall?.({ method, path, status: answer.status, units });
      await sendResponse(links.answer(answer, url), response);
    } catch (error) {
      fail(response, error);
    }
  }
}

/** A call that found no way to the seller, so that nothing was signed or sent. */
class Unsent extends Error {
  public constructor(cause: unknown) {
    super(cause instanceof NymError ? cause.message : "The seller could not be reached. Nothing was sent.");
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
 *
 * An address someone typed and a link in an email look the same from here, so a browser can read the
 * prices, which are free, and nothing else.
 */
function refusal(request: IncomingMessage): Refusal | undefined {
  const { host, origin, referer, "sec-fetch-site": site } = request.headers;
  if (!isLocal(host)) {
    return { status: 403, error: "wrong_host", message: "This only answers at 127.0.0.1 or localhost." };
  }
  const typedForPrices = site === "none" && request.method === "GET" && request.url === "/nf/info";
  // An older browser says only which page it was on.
  if (origin !== undefined || isElsewhere(referer) || (site !== undefined && !typedForPrices)) {
    return {
      status: 403,
      error: "browser_refused",
      message:
        "This came from a web browser. Any page or link could spend from the session that way, so none can. A browser can only open /nf/info here.",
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

function isElsewhere(referer: string | undefined): boolean {
  if (referer === undefined || referer === "") return false;
  return !URL.canParse(referer) || !isLocal(new URL(referer).host);
}

function forwarded(request: IncomingMessage, keepBack: (header: string) => void): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue;
    // Signed for afresh on every request. The client refuses to be given its own headers.
    if (name.startsWith("x-nf-")) continue;
    // A tool pointed here still believes it is talking to the service it was written for, and sends the
    // key it has for that service. The seller is someone else. Whoever runs the helper is told the name
    // of each header that stayed.
    if (isCredentialHeader(name)) {
      keepBack(name);
      continue;
    }
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

/** A refusal by the gate is a bare code. Whoever reads it here is told what to do about it. */
async function explained(answer: Response): Promise<{ answer: Response; refused: boolean }> {
  if (answer.status < 400 || answer.headers.has(CHARGED_HEADER)) return { answer, refused: false };
  if (answer.body === null) return { answer, refused: false };
  const { status, headers } = answer;
  // As much as a refusal could be. What a seller sends instead can be any size, and is passed on as
  // it arrives.
  const reader = answer.body.getReader();
  const start: Uint8Array[] = [];
  let ended = false;
  for (let length = 0; !ended && length <= REFUSAL_BYTES;) {
    const { done, value } = await reader.read();
    ended = done;
    if (value !== undefined) {
      start.push(value);
      length += value.byteLength;
    }
  }
  const code = ended ? errorCode(Buffer.concat(start)) : undefined;
  if (isGateErrorCode(code)) {
    return { answer: Response.json({ error: code, message: GATE_ERROR_HELP[code] }, { status }), refused: true };
  }

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const held = start.shift();
      if (held !== undefined) return controller.enqueue(held);
      const next = ended ? undefined : (await reader.read()).value;
      if (next === undefined) controller.close();
      else controller.enqueue(next);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { answer: new Response(body, { status, headers }), refused: false };
}

function errorCode(bytes: Uint8Array): unknown {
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
  if (error instanceof Unsent) {
    sendJson(response, 503, { error: "mixnet_unavailable", message: error.message });
    return;
  }
  // Read by some SDKs, which otherwise send a failed call again by themselves.
  response.setHeader("x-should-retry", "false");
  if (error instanceof OverLimit) {
    sendJson(response, 403, { error: "over_limit", message: error.message });
    return;
  }
  // This one may have been paid for already.
  sendJson(response, 502, {
    error: "seller_unreachable",
    message:
      "The seller did not answer. The call may still have reached it and been charged, so it was not sent again. Check before you repeat it.",
  });
}
