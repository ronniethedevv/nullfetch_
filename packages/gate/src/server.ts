import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createRequestHandler, sendJson } from "./adapter.ts";
import type { RequestHandlerOptions } from "./adapter.ts";
import { readClientAddress, truncateAddress } from "./client-address.ts";
import type { ClientAddressOptions } from "./client-address.ts";
import type { Gate } from "./gate.ts";

export const HEALTH_PATH = "/nf/healthz";
export const WHOAMI_PATH = "/nf/whoami";

export type RequestHandler = (request: IncomingMessage, response: ServerResponse) => void;

/** What the free endpoints report about the process answering them. */
export interface SellerIdentity {
  gate: Gate;
  apiId: bigint;
  chainId: number;
  address: ClientAddressOptions;
}

/**
 * The whole public face of a gate in front of someone's API.
 *
 * Two paths under `/nf/` are answered here, free and unsigned. Everything else is a paid request.
 */
export function createSellerHandler(
  seller: SellerIdentity,
  options: RequestHandlerOptions = {},
): (request: IncomingMessage, response: ServerResponse) => void {
  const paid = createRequestHandler(seller.gate, options);
  return (request, response) => {
    const path = pathOf(request);
    if (path === HEALTH_PATH) serveHealth(seller, request, response);
    else if (path === WHOAMI_PATH) serveWhoami(seller, request, response);
    else paid(request, response);
  };
}

export function serveHealth(seller: SellerIdentity, request: IncomingMessage, response: ServerResponse): void {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }
  // Counts and ids only. The snapshot's amounts stay inside the process: they are what the seller
  // has decrypted, and a public endpoint that served them would publish the buyer's spending.
  sendJson(response, 200, {
    ok: true,
    apiId: seller.apiId.toString(10),
    chainId: seller.chainId,
    sessions: seller.gate.snapshot().length,
  });
}

/**
 * Echoes the caller's own address back and keeps nothing.
 *
 * It exists so a Routing Report can record the seller's view of where a request came from. It is
 * free because a report has to be producible before anyone has paid for a session, or the check that
 * routing works would depend on the payment path working first.
 */
export function serveWhoami(seller: SellerIdentity, request: IncomingMessage, response: ServerResponse): void {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }

  const source = readClientAddress(headers, request.socket.remoteAddress ?? undefined, seller.address);
  // `source` goes back to the caller, who already knows it. `truncated` is what a Routing Report
  // may keep, since that file is uploaded as a workflow artifact.
  sendJson(response, 200, {
    source: source ?? null,
    truncated: truncateAddress(source) ?? null,
    trustedHops: seller.address.trustedHops,
  });
}

/** The path a request names, without its query or a trailing slash. */
export function pathOf(request: IncomingMessage): string {
  const target = request.url ?? "/";
  const query = target.indexOf("?");
  const path = query === -1 ? target : target.slice(0, query);
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/**
 * Stops accepting connections, gives the open ones `graceMs` to finish, then cuts them.
 *
 * A streamed answer can stay open for as long as its caller likes. Waiting for one would hold the
 * process past the few seconds a host allows before it kills it, and the usage this process has
 * metered is only written to disk after this returns.
 */
export async function closeServer(server: Server, graceMs: number): Promise<void> {
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  const timer = setTimeout(() => server.closeAllConnections(), graceMs);
  await closed;
  clearTimeout(timer);
}
