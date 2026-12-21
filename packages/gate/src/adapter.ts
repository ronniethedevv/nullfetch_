import type { IncomingMessage, ServerResponse } from "node:http";
import { GateRejection } from "./errors.js";
import type { Gate } from "./gate.js";
import type { IncomingRequest } from "./verify.js";

/** Bytes the gate will buffer from a request body before refusing it. */
export const MAX_BODY_BYTES = 1_048_576;

/**
 * Reads the raw body.
 *
 * Raw, because a parsed body cannot be hashed back to what was signed: `JSON.parse` followed by
 * `JSON.stringify` is not the identity on key order, whitespace or number formatting. Mount this
 * handler before any body parser.
 */
export async function readRawBody(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.byteLength;
    if (size > limit) throw new PayloadTooLarge(limit);
    chunks.push(buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export class PayloadTooLarge extends Error {
  public readonly status = 413;
  public constructor(limit: number) {
    super(`A request body over ${limit} bytes cannot be hashed in memory, so it cannot be verified.`);
    this.name = "PayloadTooLarge";
  }
}

/** Turns a Node request into what the gate verifies. Express's `req` is an `IncomingMessage`. */
export function toIncomingRequest(request: IncomingMessage, body: Uint8Array): IncomingRequest {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(name, entry);
    } else {
      headers.set(name, value);
    }
  }

  return {
    method: request.method ?? "GET",
    // `originalUrl` when Express has rewritten `url` by mounting, so the target the gate compares
    // against the signature is the one the client actually sent.
    target: (request as IncomingMessage & { originalUrl?: string }).originalUrl ?? request.url ?? "/",
    headers,
    body: body.byteLength > 0 ? body : undefined,
  };
}

/**
 * A Node request handler, which mounts in Express with `app.use(createRequestHandler(gate))`.
 *
 * Express itself is not a dependency: its `req` and `res` are Node's own types, so one handler
 * serves a bare `http.createServer` and an Express app alike.
 */
export function createRequestHandler(gate: Gate): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    void handle(gate, request, response);
  };
}

async function handle(gate: Gate, request: IncomingMessage, response: ServerResponse): Promise<void> {
  try {
    const body = await readRawBody(request);
    const result = await gate.handle(toIncomingRequest(request, body));

    response.statusCode = result.response.status;
    for (const [name, value] of result.response.headers) {
      if (name.toLowerCase() === "content-encoding") continue;
      response.setHeader(name, value);
    }
    const payload = Buffer.from(await result.response.arrayBuffer());
    response.end(payload);
  } catch (error) {
    writeError(response, error);
  }
}

function writeError(response: ServerResponse, error: unknown): void {
  if (error instanceof GateRejection) {
    sendJson(response, error.status, error.body());
    return;
  }
  if (error instanceof PayloadTooLarge) {
    sendJson(response, error.status, { error: "payload_too_large" });
    return;
  }
  // Anything else is the upstream failing or the gate itself. The body says which, and nothing
  // more: an exception message could carry an internal hostname or a stack.
  sendJson(response, 502, { error: "upstream_unavailable" });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.setHeader("content-length", Buffer.byteLength(payload).toString(10));
  response.end(payload);
}
