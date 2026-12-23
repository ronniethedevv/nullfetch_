import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { isDecoded } from "./encoding.ts";
import { GateRejection } from "./errors.ts";
import type { Gate, GateResult } from "./gate.ts";
import { HOP_BY_HOP } from "./upstream.ts";
import type { IncomingRequest } from "./verify.ts";

/** Bytes the gate will buffer from a request body before refusing it, unless told otherwise. */
export const MAX_BODY_BYTES = 1_048_576;

export interface RequestHandlerOptions {
  /**
   * The largest request body to accept, in bytes. The whole body is held in memory to be hashed, and
   * that happens before the signature can be checked, so anyone can make the gate hold this much.
   */
  maxBodyBytes?: number;
}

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
export function createRequestHandler(
  gate: Gate,
  options: RequestHandlerOptions = {},
): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    void handle(gate, options, request, response);
  };
}

async function handle(
  gate: Gate,
  options: RequestHandlerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    const body = await readRawBody(request, options.maxBodyBytes);
    await sendResult(await gate.handle(toIncomingRequest(request, body)), response);
  } catch (error) {
    sendError(response, error);
  }
}

export function sendResult(result: GateResult, response: ServerResponse): Promise<void> {
  return sendResponse(result.response, response);
}

/**
 * Sends an answer on, each part as it arrives.
 *
 * Rejects if either side goes away before the end. Pass that to `sendError`, which cuts the
 * connection, so the caller sees a broken answer rather than a short one that looks complete.
 */
export async function sendResponse(answer: Response, response: ServerResponse): Promise<void> {
  const { headers, body, status } = answer;
  // The length a decoded body came with counts the compressed bytes, and a caller that believed it
  // would stop reading partway through.
  const decoded = isDecoded(headers);

  response.statusCode = status;
  for (const [name, value] of headers) {
    if (name === "content-length" ? decoded : HOP_BY_HOP.has(name)) continue;
    if (name === "content-encoding" && decoded) continue;
    response.setHeader(name, value);
  }
  // Again, as a list: one at a time, each cookie replaces the one before it.
  const cookies = headers.getSetCookie();
  if (cookies.length > 0) response.setHeader("set-cookie", cookies);

  if (body === null) {
    response.end();
    return;
  }
  // Now, not with the first bytes: an event stream can be open for a while before it has any.
  response.flushHeaders();
  await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), response);
}

/** Answers a refusal or a failure as JSON, or cuts the connection when an answer has already begun. */
export function sendError(response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    response.destroy();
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
  // Anything else is the upstream failing or the gate itself. The body says which, and nothing
  // more: an exception message could carry an internal hostname or a stack.
  sendJson(response, 502, { error: "upstream_unavailable" });
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.setHeader("content-length", Buffer.byteLength(payload).toString(10));
  response.end(payload);
}
