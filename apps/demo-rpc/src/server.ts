import type { IncomingMessage, ServerResponse } from "node:http";
import { GateRejection, PayloadTooLarge, readRawBody, toIncomingRequest } from "@nullfetch/gate";
import type { Gate } from "@nullfetch/gate";
import { readClientAddress, truncateAddress } from "./client-address.ts";
import type { ClientAddressOptions } from "./client-address.ts";
import { ALLOWED_METHODS, checkRpcBody, rpcErrorBody } from "./jsonrpc.ts";

/** The gated path. Everything else this app serves is ungated and free. */
export const RPC_PATH = "/rpc";
export const HEALTH_PATH = "/healthz";
export const WHOAMI_PATH = "/nf/whoami";

export interface DemoServerOptions {
  gate: Gate;
  address: ClientAddressOptions;
  /** Methods served on the gated path. Defaults to the read-only allowlist. */
  allowedMethods?: readonly string[];
  /** Reported by the health endpoint so an operator can tell which API this process serves. */
  apiId: bigint;
  chainId: number;
}

/**
 * The demo seller's request handler.
 *
 * `/healthz` and `/nf/whoami` are ungated on purpose. `/nf/whoami` exists so the Routing Report
 * can record the seller's view of where a request came from, and a report has to be producible
 * before anyone has paid for a session, or the check that routing works would depend on the
 * payment path working first. Neither endpoint reveals anything about the seller: `/nf/whoami`
 * echoes the caller's own address back and keeps nothing.
 */
export function createDemoRequestHandler(
  options: DemoServerOptions,
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    void route(options, request, response);
  };
}

async function route(options: DemoServerOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = pathOf(request);

  try {
    if (path === HEALTH_PATH) {
      health(options, request, response);
      return;
    }
    if (path === WHOAMI_PATH) {
      whoami(options, request, response);
      return;
    }
    if (path === RPC_PATH) {
      await rpc(options, request, response);
      return;
    }
    sendJson(response, 404, { error: "not_found", paths: [RPC_PATH, HEALTH_PATH, WHOAMI_PATH] });
  } catch (error) {
    writeError(response, error);
  }
}

function health(options: DemoServerOptions, request: IncomingMessage, response: ServerResponse): void {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }
  // Counts and ids only. The snapshot's amounts stay inside the process: they are what the seller
  // has decrypted, and a public endpoint that served them would publish the buyer's spending.
  sendJson(response, 200, {
    ok: true,
    apiId: options.apiId.toString(10),
    chainId: options.chainId,
    sessions: options.gate.snapshot().length,
  });
}

function whoami(options: DemoServerOptions, request: IncomingMessage, response: ServerResponse): void {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }

  const source = readClientAddress(headers, request.socket.remoteAddress ?? undefined, options.address);
  // `source` goes back to the caller, who already knows it. `truncated` is what a Routing Report
  // may keep, since that file is uploaded as a workflow artifact.
  sendJson(response, 200, {
    source: source ?? null,
    truncated: truncateAddress(source) ?? null,
    trustedHops: options.address.trustedHops,
  });
}

async function rpc(options: DemoServerOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== "POST") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }

  const body = await readRawBody(request);

  // The policy check runs before the gate, so a method this seller does not serve is never
  // metered. It costs nothing to answer and leaks nothing: the allowlist is published.
  const check = checkRpcBody(body.byteLength > 0 ? body : undefined, options.allowedMethods ?? ALLOWED_METHODS);
  if (!check.ok) {
    const status = check.code === "method_not_allowed" ? 403 : 400;
    sendJson(response, status, { error: check.code, message: check.message });
    return;
  }

  const result = await options.gate.handle(toIncomingRequest(request, body));

  response.statusCode = result.response.status;
  for (const [name, value] of result.response.headers) {
    // The gate asked the upstream for an identity encoding, but a proxy that copied this header
    // while re-sending a decoded body would hand the client an undecodable response.
    if (name.toLowerCase() === "content-encoding") continue;
    response.setHeader(name, value);
  }
  response.end(Buffer.from(await result.response.arrayBuffer()));
}

function pathOf(request: IncomingMessage): string {
  const target = request.url ?? "/";
  const query = target.indexOf("?");
  const path = query === -1 ? target : target.slice(0, query);
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function writeError(response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    response.end();
    return;
  }
  if (error instanceof GateRejection) {
    sendJson(response, error.status, error.body());
    return;
  }
  if (error instanceof PayloadTooLarge) {
    sendJson(response, error.status, { error: "payload_too_large" });
    return;
  }
  // The upstream failed, or this process did. Which, and nothing more: an exception message can
  // carry an internal hostname or a stack.
  response.statusCode = 502;
  response.setHeader("content-type", "application/json");
  response.end(rpcErrorBody(-32603, "The upstream did not answer."));
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.setHeader("content-length", Buffer.byteLength(payload).toString(10));
  response.end(payload);
}
