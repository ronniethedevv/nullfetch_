import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { INFO_BYTES, INFO_PATH, NF_HEADERS, RECEIPT_PATH } from "@nullfetch/client";
import type { Address, Hex } from "viem";
import {
  MAX_BODY_BYTES,
  createRequestHandler,
  readRawBody,
  sendError,
  sendJson,
  sendResponse,
  toIncomingRequest,
} from "./adapter.ts";
import type { RequestHandlerOptions } from "./adapter.ts";
import { readClientAddress, truncateAddress } from "./client-address.ts";
import type { ClientAddressOptions } from "./client-address.ts";
import type { ApiDescription } from "./description.ts";
import { GateStartupError } from "./errors.ts";
import type { Gate } from "./gate.ts";
import type { ReceiptBook } from "./receipts.ts";
import { PAYMENT_HEADER } from "./x402.ts";
import type { X402Door } from "./x402.ts";

export const HEALTH_PATH = "/nf/healthz";
export const WHOAMI_PATH = "/nf/whoami";
export { INFO_PATH, RECEIPT_PATH };

/** What cUSDC reports on chain 97, and what every amount here is written in. */
const TOKEN_DECIMALS = 6;

export type RequestHandler = (request: IncomingMessage, response: ServerResponse) => void;

/** What the free endpoints report about the process answering them. */
export interface SellerIdentity {
  gate: Gate;
  apiId: bigint;
  chainId: number;
  vault: Address;
  address: ClientAddressOptions;
  /** The listing's price now, in token base units. */
  price: () => Promise<bigint>;
  /** What the API does and how it is called, in the seller's words. */
  about?: ApiDescription;
  docsUrl?: string;
  /** The largest request it takes. */
  maxBodyBytes?: number;
  /** Where a buyer approves an app. */
  appUrl?: string;
  /** Takes ordinary x402 payments as well, when the seller wants them. */
  x402?: X402Door;
  /** The one the gate was given. Without it there are no receipts. */
  receipts?: ReceiptBook;
}

/**
 * The whole public face of a gate in front of someone's API.
 *
 * Four paths under `/nf/` are answered here, free and unsigned. Everything else is a paid request.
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
    else if (path === INFO_PATH) void serveInfo(seller, request, response);
    else if (path.startsWith(RECEIPT_PATH)) void serveReceipt(seller, request, response);
    else if (claimsSession(request)) paid(request, response);
    else void serveWithoutSession(seller, request, response, () => readRawBody(request, options.maxBodyBytes));
  };
}

export function serveHealth(seller: SellerIdentity, request: IncomingMessage, response: ServerResponse): void {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }
  const { secondsBehind, takingCalls } = seller.gate.chain();
  // Counts and ids only. The snapshot's amounts stay inside the process: they are what the seller
  // has decrypted, and a public endpoint that served them would publish the buyer's spending.
  //
  // Still a 200 while no calls are taken. A host restarts what fails its health check, or stops sending it
  // anything, and neither helps here: a gate has to read the chain to start.
  sendJson(response, 200, {
    ok: true,
    apiId: seller.apiId.toString(10),
    chainId: seller.chainId,
    sessions: seller.gate.snapshot().length,
    takingCalls,
    secondsBehindChain: secondsBehind,
  });
}

/** Whether a request says anything at all about a session, true or not. */
export function claimsSession(request: IncomingMessage): boolean {
  return Object.values(NF_HEADERS).some((name) => request.headers[name] !== undefined);
}

/**
 * Answers a call that claims no session.
 *
 * Paid for with x402 where the seller takes it. Otherwise a refusal that says how to pay, with the code a wrong
 * session gets: most callers here are an agent or a person trying the address out. All of it is on chain or at
 * `/nf/info` for anyone to read. A request that does claim a session is answered by the gate, with the code and
 * nothing else.
 */
export async function serveWithoutSession(
  seller: SellerIdentity,
  request: IncomingMessage,
  response: ServerResponse,
  readBody: () => Promise<Uint8Array> = () => readRawBody(request),
): Promise<void> {
  try {
    const payment = request.headers[PAYMENT_HEADER];
    if (seller.x402 !== undefined && typeof payment === "string") {
      const incoming = toIncomingRequest(request, await readBody());
      await sendResponse(await seller.x402.handle(incoming, payment), response);
      return;
    }
    const { target, method } = toIncomingRequest(request, new Uint8Array());
    const asked = await seller.x402?.ask({ target, method });
    asked?.forEach((value, name) => void response.setHeader(name, value));
    sendJson(response, asked === undefined ? 403 : 402, howToPay(seller, asked !== undefined));
  } catch (error) {
    sendError(response, error);
  }
}

function howToPay(seller: SellerIdentity, takesX402: boolean) {
  const { origin } = seller.gate.terms;
  const privately =
    "This API is paid for by the call, from a NullFetch session. A buyer opens one by approving an app, and the app signs each request.";
  return {
    error: "unknown_session",
    message: takesX402
      ? `${privately} What it spends is encrypted on chain. It can also be paid for one call at a time with x402, in public.`
      : privately,
    prices: `${origin}${INFO_PATH}`,
    approve: seller.appUrl === undefined ? null : `${seller.appUrl}/#/buyer`,
    docs: seller.docsUrl ?? null,
    listing: { chainId: seller.chainId, vault: seller.vault, apiId: seller.apiId.toString(10) },
  };
}

/** What is for sale and for how much, for someone deciding whether to buy. */
export async function serveInfo(
  seller: SellerIdentity,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }
  let price: bigint;
  try {
    price = await seller.price();
  } catch {
    sendJson(response, 503, { error: "price_unavailable" });
    return;
  }
  response.statusCode = 200;
  response.setHeader("content-type", "application/json");
  response.setHeader("x-content-type-options", "nosniff");
  response.end(infoPage(seller, price));
}

/**
 * The listing on chain has a name, an address and one price. The routes and their multiples are only
 * here, and they are the seller's word: a session pays the price it was opened at times the multiple
 * in force when it calls. What binds the seller is the cap, which nothing on this page can change.
 *
 * Laid out over several lines because people open it in a browser.
 */
export function infoPage(seller: SellerIdentity, price: bigint): string {
  const { gate, about, x402, receipts } = seller;
  const { origin, routes, chargesErrors, identifiesBuyer } = gate.terms;
  const costing = (units: bigint) => ({ price: `${decimal(price * units)} cUSDC`, units: Number(units) });
  const info = {
    origin,
    description: about?.description ?? null,
    limits: about?.limits ?? null,
    docs: seller.docsUrl ?? null,
    listing: { chainId: seller.chainId, vault: seller.vault, apiId: seller.apiId.toString(10) },
    routes: routes.map(({ method, path, units }) => ({
      method: method === "*" ? "any" : method,
      path,
      ...costing(units),
    })),
    examples: (about?.examples ?? []).map(({ description, method, path, units, ...sent }) => ({
      description,
      method,
      path,
      ...costing(units),
      ...sent,
    })),
    notCharged: chargesErrors ? "401 and 5xx" : "4xx and 5xx",
    maxBodyBytes: seller.maxBodyBytes ?? MAX_BODY_BYTES,
    takingCalls: gate.chain().takingCalls,
    apiLearnsWhoIsCalling: identifiesBuyer,
    takesX402: x402 !== undefined,
    signsReceipts: receipts !== undefined,
  };
  return `${JSON.stringify(info, null, 2)}\n`;
}

/** Stops a seller whose page is too long to be read: buyers would see the listing as not confirmed, and not why. */
export function checkInfoPage(seller: SellerIdentity, price: bigint): void {
  const bytes = Buffer.byteLength(infoPage(seller, price));
  if (bytes <= INFO_BYTES) return;
  throw new GateStartupError(
    `The page at ${INFO_PATH} would be ${bytes} bytes, and buyers' programs read ${INFO_BYTES} at most, so they could not tell that this listing is yours. Shorten the examples, or cover more with each route.`,
  );
}

/** Hands an app the signed receipt for a request it made, for a few minutes after the answer. */
export async function serveReceipt(
  seller: SellerIdentity,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (request.method !== "GET") {
    sendJson(response, 405, { error: "method_not_allowed" });
    return;
  }
  const asked = /^(\d{1,78})\/(0x[0-9a-fA-F]{32})$/.exec(pathOf(request).slice(RECEIPT_PATH.length));
  try {
    const receipt =
      asked === null ? undefined : await seller.receipts?.find(BigInt(asked[1] as string), asked[2] as Hex);
    if (receipt === undefined) sendJson(response, 404, { error: "no_receipt" });
    else sendJson(response, 200, receipt);
  } catch (error) {
    sendError(response, error);
  }
}

function decimal(amount: bigint): string {
  const digits = amount.toString(10).padStart(TOKEN_DECIMALS + 1, "0");
  const whole = digits.slice(0, -TOKEN_DECIMALS);
  const fraction = digits.slice(-TOKEN_DECIMALS).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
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
