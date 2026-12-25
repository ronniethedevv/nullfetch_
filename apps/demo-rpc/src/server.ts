import type { IncomingMessage, ServerResponse } from "node:http";
import { CHARGED_HEADER } from "@nullfetch/client";
import {
  GateRejection,
  INFO_PATH,
  PayloadTooLarge,
  RECEIPT_PATH,
  WHOAMI_PATH,
  claimsSession,
  pathOf,
  readRawBody,
  sendError,
  sendJson,
  sendResult,
  serveHealth,
  serveInfo,
  serveReceipt,
  serveWhoami,
  serveWithoutSession,
  toIncomingRequest,
} from "@nullfetch/gate";
import type { SellerIdentity } from "@nullfetch/gate";
import { ALLOWED_METHODS, checkRpcBody, rpcErrorBody } from "./jsonrpc.ts";

/** The gated path. Everything else this app serves is ungated and free. */
export const RPC_PATH = "/rpc";
export const HEALTH_PATH = "/healthz";
export { WHOAMI_PATH };

export interface DemoServerOptions extends SellerIdentity {
  /** Methods served on the gated path. Defaults to the read-only allowlist. */
  allowedMethods?: readonly string[];
}

/** The demo seller's request handler. Everything but `/rpc` is ungated on purpose. */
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
      response.setHeader(CHARGED_HEADER, "0");
      serveHealth(options, request, response);
      return;
    }
    if (path === WHOAMI_PATH) {
      serveWhoami(options, request, response);
      return;
    }
    if (path === INFO_PATH) {
      await serveInfo(options, request, response);
      return;
    }
    if (path.startsWith(RECEIPT_PATH)) {
      await serveReceipt(options, request, response);
      return;
    }
    if (path === RPC_PATH) {
      await rpc(options, request, response);
      return;
    }
    sendFree(response, 404, { error: "not_found", paths: [RPC_PATH, HEALTH_PATH, INFO_PATH, WHOAMI_PATH] });
  } catch (error) {
    writeError(response, error);
  }
}

async function rpc(options: DemoServerOptions, request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method !== "POST") {
    sendFree(response, 405, { error: "method_not_allowed" });
    return;
  }

  const body = await readRawBody(request);

  // The policy check runs before the gate, so a method this seller does not serve is never
  // metered. It costs nothing to answer and leaks nothing: the allowlist is published.
  const check = checkRpcBody(body.byteLength > 0 ? body : undefined, options.allowedMethods ?? ALLOWED_METHODS);
  if (!check.ok) {
    const status = check.code === "method_not_allowed" ? 403 : 400;
    sendFree(response, status, { error: check.code, message: check.message });
    return;
  }

  if (!claimsSession(request)) {
    await serveWithoutSession(options, request, response, async () => body);
    return;
  }
  await sendResult(await options.gate.handle(toIncomingRequest(request, body)), response);
}

function writeError(response: ServerResponse, error: unknown): void {
  if (response.headersSent || error instanceof GateRejection || error instanceof PayloadTooLarge) {
    sendError(response, error);
    return;
  }
  // The upstream failed, or this process did. Which, and nothing more: an exception message can
  // carry an internal hostname or a stack.
  response.statusCode = 502;
  response.setHeader("content-type", "application/json");
  response.setHeader(CHARGED_HEADER, "0");
  response.end(rpcErrorBody(-32603, "The upstream did not answer."));
}

/**
 * An answer of this seller's own, which costs nothing.
 *
 * It says so because a buyer keeps count. An error that does not say what it cost, and is not one of the gate's
 * refusals, has to be counted as one that may have been charged.
 */
function sendFree(response: ServerResponse, status: number, body: unknown): void {
  response.setHeader(CHARGED_HEADER, "0");
  sendJson(response, status, body);
}
