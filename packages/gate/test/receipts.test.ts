import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHARGED_HEADER,
  RECEIPT_PATH,
  createNullFetchClient,
  receiptMatches,
  receiptSigners,
  unitsCharged,
} from "@nullfetch/client";
import type { Receipt } from "@nullfetch/client";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { createGate } from "../src/gate.ts";
import type { GateOptions } from "../src/gate.ts";
import { RECEIPT_SECONDS, createReceiptBook } from "../src/receipts.ts";
import { createSellerHandler } from "../src/server.ts";
import {
  API_ID,
  CHAIN_ID,
  OTHER_KEY,
  SESSION_ACCOUNT,
  SESSION_KEY,
  VAULT,
  fakeSource,
  makeSession,
} from "./helpers.ts";

const SETTLER = privateKeyToAccount(OTHER_KEY);

const open: Server[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** An API, a gate in front of it that signs receipts, and an app with a session there. */
async function seller(
  api: (request: IncomingMessage, response: ServerResponse) => void,
  options: Partial<GateOptions> = {},
  tamper: (receipt: Record<string, unknown>) => unknown = (receipt) => receipt,
) {
  const clock = { now: Math.floor(Date.now() / 1000) };
  const upstreamUrl = await listen(api);
  let handler: (request: IncomingMessage, response: ServerResponse) => void = () => {};
  const origin = await listen((request, response) => handler(request, response));
  const receipts = createReceiptBook({ chainId: CHAIN_ID, vault: VAULT, account: SETTLER, now: () => clock.now });
  const gate = await createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: origin,
    upstreamUrl,
    sessions: fakeSource([makeSession()]),
    statePath: join(tmpdir(), `nf-receipts-${process.pid}-${Math.random().toString(16).slice(2)}.json`),
    receipts,
    ...options,
  });
  handler = createSellerHandler({
    gate,
    apiId: API_ID,
    chainId: CHAIN_ID,
    vault: VAULT,
    address: { trustedHops: 0 },
    price: async () => 1_000n,
    receipts,
  });
  const client = createNullFetchClient({
    session: `7:${SESSION_KEY}`,
    origin,
    chainId: CHAIN_ID,
    vault: VAULT,
    fetch: async (url, init) => {
      const response = await fetch(url, init);
      if (!String(url).includes(RECEIPT_PATH) || !response.ok) return response;
      return Response.json(tamper((await response.json()) as Record<string, unknown>));
    },
  });
  /** One call, the whole of its answer, and its receipt. */
  async function call(path: string, init: { method?: string; body?: string } = {}) {
    const response = await client.fetch(path, init);
    const body = new Uint8Array(await response.arrayBuffer());
    return { response, body, receipt: await client.receipt(response, body) };
  }
  return { origin, gate, client, clock, call };
}

const sayJson = (_: IncomingMessage, response: ServerResponse) => {
  response.setHeader("content-type", "application/json");
  response.end('{"price":"61234.50"}');
};

describe("a receipt", () => {
  it("is signed by the key that settles, for the request the app signed and the bytes it got", async () => {
    const { call, origin } = await seller(sayJson, { routes: ["* /*", "POST /v1/quote x3"] });
    const { body, receipt } = await call("/v1/quote", { method: "POST", body: '{"pair":"BTC"}' });

    expect(receipt).toMatchObject({
      chainId: CHAIN_ID,
      vault: VAULT,
      request: { origin, sessionId: "7", method: "POST", path: "/v1/quote" },
      answer: { status: 200, units: 3, sessionTotal: "3000" },
    });
    expect(await receiptSigners(receipt!)).toEqual({ app: SESSION_ACCOUNT.address, seller: SETTLER.address });
    const request = new TextEncoder().encode('{"pair":"BTC"}');
    expect(await receiptMatches(receipt!, { request, answer: body })).toBe(true);
    expect(await receiptMatches(receipt!, { request, answer: new TextEncoder().encode('{"price":"1.00"}') })).toBe(
      false,
    );
    expect(await receiptMatches(receipt!, { answer: body })).toBe(false);
  });

  it("still says the same after a trip through a file, and not after a change", async () => {
    const { call } = await seller(sayJson);
    const { receipt } = await call("/v1/quote");
    const kept = JSON.parse(JSON.stringify(receipt)) as Receipt;
    expect(await receiptSigners(kept)).toEqual({ app: SESSION_ACCOUNT.address, seller: SETTLER.address });

    // Whatever is changed, one of the two signatures no longer leads to the key it should.
    const changes: ((receipt: Receipt) => void)[] = [
      (changed) => (changed.request.path = "/v1/other"),
      (changed) => (changed.request.sessionId = "8"),
      (changed) => (changed.request.ts = "1"),
      (changed) => (changed.answer.status = 500),
      (changed) => (changed.answer.units = 0),
      (changed) => (changed.answer.sessionTotal = "0"),
      (changed) => (changed.answer.servedAt += 1),
      (changed) => (changed.answer.bodySha256 = `0x${"00".repeat(32)}`),
      (changed) => (changed.vault = "0x2222222222222222222222222222222222222222"),
      (changed) => (changed.chainId = 56),
    ];
    for (const change of changes) {
      const changed = structuredClone(kept);
      change(changed);
      expect((await receiptSigners(changed))?.seller, change.toString()).not.toBe(SETTLER.address);
    }
    const garbled = structuredClone(kept);
    garbled.answer.signature = "0x00";
    expect(await receiptSigners(garbled)).toBeUndefined();
  });

  it("covers an answer that arrives in pieces, one with no body, and one that cost nothing", async () => {
    const { call } = await seller((request, response) => {
      if (request.url === "/v1/none") return void response.writeHead(204).end();
      if (request.url === "/v1/missing") return void response.writeHead(404).end("no such thing");
      response.write("one ");
      setTimeout(() => response.end("two"), 20);
    });

    const streamed = await call("/v1/stream");
    expect(new TextDecoder().decode(streamed.body)).toBe("one two");
    expect(streamed.receipt?.answer).toMatchObject({ status: 200, units: 1 });
    expect((await call("/v1/none")).receipt?.answer).toMatchObject({ status: 204, units: 1 });
    const missing = await call("/v1/missing");
    expect(missing.response.headers.get(CHARGED_HEADER)).toBe("0");
    expect(missing.receipt?.answer).toMatchObject({ status: 404, units: 0 });
  });

  it("has the seller's total for the session, up to that call and with it", async () => {
    const { call, gate } = await seller(
      (request, response) => {
        if (request.url === "/v1/missing") return void response.writeHead(404).end();
        if (request.url !== "/v1/broken") return sayJson(request, response);
        response.write("the first half");
        setTimeout(() => response.destroy(), 20);
      },
      { routes: ["* /*", "GET /v1/dear x4"] },
    );
    const total = async (path: string) => (await call(path)).receipt?.answer.sessionTotal;

    expect(await total("/v1/quote")).toBe("1000");
    expect(await total("/v1/dear")).toBe("5000");
    // Free, so the total stays where it was. And what was given back is in none that come after it.
    expect(await total("/v1/missing")).toBe("5000");
    await expect(call("/v1/broken")).rejects.toThrow();
    expect(await total("/v1/quote")).toBe("6000");

    // What has been settled is still in it: it is what the session has cost, not what is owed.
    gate.ledger.markSettled(7n, 6_000n);
    expect(await total("/v1/quote")).toBe("7000");
  });

  it("leaves out of the total what was charged while the answer was on its way", async () => {
    const waiting: ServerResponse[] = [];
    const { client } = await seller((request, response) => {
      if (request.url !== "/v1/slow") return void response.end("quick");
      response.write("one ");
      waiting.push(response);
    });
    const slow = await client.fetch("/v1/slow");
    const quick = await client.fetch("/v1/quick");
    waiting[0]?.end("two");

    const read = async (response: Response) =>
      (await client.receipt(response, new Uint8Array(await response.arrayBuffer())))?.answer.sessionTotal;
    expect(await read(quick)).toBe("2000");
    expect(await read(slow)).toBe("1000");
  });

  it("is for what the app was sent, not for what the API said", async () => {
    let api = "";
    const { call, origin } = await seller((request, response) => {
      api = `http://${request.headers.host}`;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ next: `${api}/v1/page/2` }));
    });
    const { body, receipt } = await call("/v1/page/1");
    expect(JSON.parse(new TextDecoder().decode(body))).toEqual({ next: `${origin}/v1/page/2` });
    expect(await receiptMatches(receipt!, { answer: body })).toBe(true);
  });

  it("is not given for an answer that broke off, or for a call the gate refused", async () => {
    const { client } = await seller((_, response) => {
      response.write("the first half");
      setTimeout(() => response.destroy(), 20);
    });
    const broken = await client.fetch("/v1/stream");
    await expect(broken.arrayBuffer()).rejects.toThrow();
    expect(await client.receipt(broken, new TextEncoder().encode("the first half"))).toBeUndefined();

    const { call: refused } = await seller(sayJson, { routes: ["GET /v1/*"] });
    const { response, receipt } = await refused("/other");
    expect(response.status).toBe(404);
    expect(receipt).toBeUndefined();
  });

  it("can be had for ten minutes, by whoever has the request's nonce", async () => {
    const { client, clock, origin } = await seller(sayJson);
    const response = await client.fetch("/v1/quote");
    const body = new Uint8Array(await response.arrayBuffer());
    clock.now += RECEIPT_SECONDS - 1;
    const receipt = await client.receipt(response, body);
    expect(receipt).toBeDefined();

    const nonce = `0x${receipt!.request.nonce.slice(-32)}`;
    const ask = async (path: string, init?: RequestInit) =>
      (await fetch(`${origin}${RECEIPT_PATH}${path}`, init)).status;
    expect(await ask(`7/${nonce}`)).toBe(200);
    expect(await ask(`8/${nonce}`)).toBe(404);
    expect(await ask(`7/0x${"00".repeat(16)}`)).toBe(404);
    expect(await ask("7")).toBe(404);
    expect(await ask(`7/${nonce}`, { method: "POST" })).toBe(405);
    clock.now += 1;
    expect(await ask(`7/${nonce}`)).toBe(404);
  });

  it("costs nothing to ask for, and says so to whoever keeps count", async () => {
    const { client, gate, origin } = await seller(sayJson);
    const response = await client.fetch("/v1/quote");
    await client.receipt(response, new Uint8Array(await response.arrayBuffer()));
    expect(gate.ledger.usageOf(7n).unsettled).toBe(1_000n);
    const path = `${RECEIPT_PATH}7/0x${"00".repeat(16)}`;
    expect(unitsCharged(await fetch(`${origin}${path}`), path)).toBe(0);
  });
});

describe("a receipt that is not for the answer it came with", () => {
  const other = `0x${"11".repeat(32)}`;
  it.each([
    ["other bytes", { bodySha256: other }],
    ["another status", { status: 500 }],
    ["another cost", { units: 9 }],
    ["no signature", { signature: "0x" }],
    ["a cost that is no number", { units: "1" }],
    ["no total", { sessionTotal: undefined }],
    // The same number, and the seller's signature is good for it. Whoever reads the file has to see it as it is.
    ["a total that is not in plain digits", { sessionTotal: "0x3e8" }],
    ["a total that no vault could hold", { sessionTotal: "9".repeat(30) }],
  ])("is left out when it names %s", async (_, change) => {
    const { call } = await seller(sayJson, {}, (receipt) => ({ ...receipt, ...change }));
    const { response, receipt } = await call("/v1/quote");
    expect(response.status).toBe(200);
    expect(receipt).toBeUndefined();
  });

  it("is left out when the seller sends nothing like one, and the answer is still there", async () => {
    const { call } = await seller(sayJson, {}, () => null);
    const { body, receipt } = await call("/v1/quote");
    expect(new TextDecoder().decode(body)).toContain("61234.50");
    expect(receipt).toBeUndefined();
  });
});

describe("the receipts a gate remembers", () => {
  const message = (nonce: number) => ({
    origin: "https://gate.example.com",
    sessionId: 7n,
    method: "GET",
    path: "/",
    contentType: "",
    bodyHash: `0x${"00".repeat(32)}` as const,
    ts: 1n,
    nonce: `0x${nonce.toString(16).padStart(64, "0")}` as const,
  });
  const served = { status: 200, bodySha256: `0x${"22".repeat(32)}` as const, units: 1n, sessionTotal: 1_000n };
  const nonceOf = (nonce: number) => `0x${nonce.toString(16).padStart(32, "0")}` as const;

  it("are no more than so many, and the oldest go first", async () => {
    const book = createReceiptBook({ chainId: CHAIN_ID, vault: VAULT, account: SETTLER, now: () => 100, most: 3 });
    for (let nonce = 1; nonce <= 5; nonce += 1) book.note(message(nonce), served);
    const found = await Promise.all([1, 2, 3, 4, 5].map((nonce) => book.find(7n, nonceOf(nonce))));
    expect(found.map((receipt) => receipt !== undefined)).toEqual([false, false, true, true, true]);
  });

  it("are signed once, however often one is asked for", async () => {
    let signed = 0;
    const account = {
      signTypedData: (async (data: Parameters<typeof SETTLER.signTypedData>[0]) => {
        signed += 1;
        return SETTLER.signTypedData(data);
      }) as typeof SETTLER.signTypedData,
    };
    const book = createReceiptBook({ chainId: CHAIN_ID, vault: VAULT, account, now: () => 100 });
    book.note(message(1), served);
    expect(signed).toBe(0);
    const [first, second] = await Promise.all([book.find(7n, nonceOf(1)), book.find(7n, nonceOf(1))]);
    expect(first).toEqual(second);
    expect(signed).toBe(1);
  });
});
