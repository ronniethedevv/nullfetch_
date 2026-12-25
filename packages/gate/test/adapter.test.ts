import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, createRequestHandler } from "../src/adapter.ts";
import type { RequestHandlerOptions } from "../src/adapter.ts";
import { createGate } from "../src/gate.ts";
import type { Gate, GateOptions } from "../src/gate.ts";
import { EMPTY_STATE, STATE_VERSION, loadState, saveState } from "../src/state.ts";
import { API_ID, CHAIN_ID, PRICE, VAULT, fakeSource, jsonResponse, makeClient, makeSession } from "./helpers.ts";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

async function statePath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "nf-state-")), "state.json");
}

/**
 * Opens a loopback port before the gate exists.
 *
 * The gate's `publicOrigin` has to be the origin the client will sign, and that includes the port,
 * so the port has to be known first. The handler is attached once the gate is built.
 */
async function openPort(): Promise<{ url: string; use: (gate: Gate, options?: RequestHandlerOptions) => void }> {
  let handler: ReturnType<typeof createRequestHandler> | undefined;
  const server = createServer((request, response) => {
    if (handler === undefined) {
      response.statusCode = 503;
      response.end();
      return;
    }
    handler(request, response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    use: (gate, options) => {
      handler = createRequestHandler(gate, options);
    },
  };
}

async function gateFor(
  origin: string,
  upstream: typeof globalThis.fetch = (async () => jsonResponse({ result: "0x1" })) as never,
): Promise<Gate> {
  return createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: origin,
    upstreamUrl: "https://upstream.example.com/rpc",
    sessions: fakeSource([makeSession()]),
    statePath: await statePath(),
    now: () => Math.floor(Date.now() / 1000),
    fetch: upstream,
  });
}

describe("the Node handler", () => {
  it("serves a signed request and returns the upstream's answer", async () => {
    const port = await openPort();
    port.use(await gateFor(port.url));

    const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: port.url });
    const request = await client.sign(`${port.url}/rpc`, { method: "POST", body: '{"id":1}' });

    const response = await fetch(request.url, { method: "POST", headers: request.headers, body: '{"id":1}' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "0x1" });
  });

  it("answers a rejection as JSON with the code and nothing else", async () => {
    const port = await openPort();
    port.use(await gateFor(port.url));

    const response = await fetch(`${port.url}/rpc`, { method: "POST", body: "{}" });

    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ error: "unknown_session" });
  });

  it("answers 502 when the upstream is unreachable, with no internal detail", async () => {
    const port = await openPort();
    port.use(
      await gateFor(port.url, (async () => {
        throw new TypeError("connect ECONNREFUSED 10.0.0.5:9999");
      }) as never),
    );

    const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: port.url });
    const request = await client.sign(`${port.url}/rpc`, { method: "POST", body: "{}" });
    const response = await fetch(request.url, { method: "POST", headers: request.headers, body: "{}" });

    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: string };
    expect(body).toEqual({ error: "upstream_unavailable" });
    expect(JSON.stringify(body)).not.toContain("10.0.0.5");
  });

  it("refuses a body it cannot hold in memory to hash", async () => {
    const port = await openPort();
    port.use(await gateFor(port.url));

    const response = await fetch(`${port.url}/rpc`, {
      method: "POST",
      body: "x".repeat(MAX_BODY_BYTES + 1),
    });

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large" });
  });

  it("meters a served call, so the gate's books move", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url);
    port.use(gate);

    const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: port.url });
    const request = await client.sign(`${port.url}/rpc`, { method: "POST", body: "{}" });
    await fetch(request.url, { method: "POST", headers: request.headers, body: "{}" });

    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });
});

/**
 * An API as a seller already runs it, with the gate in front, over real sockets.
 *
 * Compression, streaming and a connection that dies partway through all happen inside `fetch` or
 * between it and the socket, so a stubbed upstream would pass every one of these tests by leaving
 * out the part that can go wrong.
 */
async function sellerWith(
  api: (request: IncomingMessage, response: ServerResponse) => void,
  overrides: Partial<GateOptions> = {},
) {
  const seen: string[] = [];
  const upstream = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    api(request, response);
  });
  servers.push(upstream);
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));

  const port = await openPort();
  const gate = await createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: port.url,
    upstreamUrl: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    sessions: fakeSource([makeSession()]),
    statePath: await statePath(),
    ...overrides,
  });
  port.use(gate);

  const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: port.url });
  return { gate, seen, url: port.url, call: (path: string, init = {}) => client.fetch(`${port.url}${path}`, init) };
}

const owed = (gate: Gate) => gate.ledger.usageOf(7n).unsettled;

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
}

describe("in front of an API that already exists", () => {
  it("reaches the route that was asked for, with its query and body", async () => {
    const seller = await sellerWith((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => response.end(`${request.url} ${Buffer.concat(chunks).toString()}`));
    });

    expect(await (await seller.call("/v1/users/42")).text()).toBe("/v1/users/42 ");
    expect(await (await seller.call("/v1/search?q=bnb", { method: "POST", body: "hello" })).text()).toBe(
      "/v1/search?q=bnb hello",
    );
    expect(seller.seen).toEqual(["GET /v1/users/42", "POST /v1/search?q=bnb"]);
  });

  // The length it arrives with counts the compressed bytes. Copied onto the decoded body, it had
  // the caller stop reading after the first few dozen.
  it("delivers all of an answer the API compressed without being asked", async () => {
    const payload = JSON.stringify({ rows: "x".repeat(5_000) });
    const seller = await sellerWith((_request, response) => {
      const body = gzipSync(payload);
      response.setHeader("content-encoding", "gzip");
      response.setHeader("content-length", body.byteLength);
      response.end(body);
    });

    const response = await seller.call("/v1/report");

    expect(await response.text()).toBe(payload);
    expect(response.headers.get("content-encoding")).toBeNull();
  });

  // `fetch` hands over what it cannot decode as it came, and without the header nobody could tell.
  it("says how an answer is encoded when it could not be decoded on the way", async () => {
    const seller = await sellerWith((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.setHeader("content-encoding", "x-custom");
      response.end("\u0001\u0002packed");
    });

    const response = await seller.call("/v1/report");

    expect(response.headers.get("content-encoding")).toBe("x-custom");
    expect(await response.text()).toBe("\u0001\u0002packed");
  });

  it("does not offer to carry on partway through an answer whose links it changed", async () => {
    const seller = await sellerWith((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.setHeader("accept-ranges", "bytes");
      response.setHeader("etag", '"v1"');
      response.end("{}");
    });

    const { headers } = await seller.call("/v1/report");

    expect(headers.get("accept-ranges")).toBeNull();
    expect(headers.get("etag")).toBe('"v1"');
  });

  it("keeps the length of an answer that was not compressed, and of a HEAD", async () => {
    const seller = await sellerWith((_request, response) => {
      response.setHeader("content-length", 11);
      response.end("hello there");
    });

    expect((await seller.call("/v1/file")).headers.get("content-length")).toBe("11");
    const head = await seller.call("/v1/file", { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe("11");
    expect(await head.text()).toBe("");
  });

  it("passes a stream on as it arrives, headers first", async () => {
    let api: ServerResponse | undefined;
    const seller = await sellerWith((_request, response) => {
      api = response;
      response.setHeader("content-type", "text/event-stream");
      response.flushHeaders();
    });

    // The API has not sent a byte of the body yet, and nothing below lets it finish until the
    // caller has the part before. A gate that waited for the end would never get past this line.
    const response = await seller.call("/v1/events");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const reader = response.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);

    api?.write("data: 1\n\n");
    expect(await next()).toBe("data: 1\n\n");
    api?.write("data: 2\n\n");
    expect(await next()).toBe("data: 2\n\n");
    api?.end();
    expect((await reader.read()).done).toBe(true);
    expect(owed(seller.gate)).toBe(PRICE);
  });

  it("keeps every cookie rather than the last one", async () => {
    const seller = await sellerWith((_request, response) => {
      response.setHeader("set-cookie", ["a=1; Path=/", "b=2; Expires=Wed, 21 Oct 2026 07:28:00 GMT"]);
      response.end("ok");
    });

    expect((await seller.call("/v1/login")).headers.getSetCookie()).toEqual([
      "a=1; Path=/",
      "b=2; Expires=Wed, 21 Oct 2026 07:28:00 GMT",
    ]);
  });

  it("signs in to the API with the seller's key, and never shows it to the caller", async () => {
    const seller = await sellerWith(
      (request, response) => {
        response.statusCode = request.headers["x-api-key"] === "seller-key" ? 200 : 401;
        response.end("answer");
      },
      { upstreamHeaders: { "x-api-key": "seller-key" } },
    );

    const response = await seller.call("/v1/users", { headers: { "x-api-key": "guess" } });

    expect(response.status).toBe(200);
    expect(JSON.stringify([...response.headers])).not.toContain("seller-key");
  });

  it("gives the charge back when the API dies partway, and does not pass it off as complete", async () => {
    let api: ServerResponse | undefined;
    const seller = await sellerWith((_request, response) => {
      api = response;
      response.write("the first half");
    });

    const response = await seller.call("/v1/report");
    expect(owed(seller.gate)).toBe(PRICE);
    api?.destroy();

    await expect(response.text()).rejects.toThrow();
    expect(owed(seller.gate)).toBe(0n);
  });

  // Servers drop a connection that takes nothing for a while. A caller who read most of a large answer
  // and then sat still would have had it for nothing.
  it("keeps the charge when the API gave up on a caller who would not read", async () => {
    let api: ServerResponse | undefined;
    const seller = await sellerWith((_request, response) => {
      api = response;
      response.write(Buffer.alloc(8_000_000));
    });

    const response = await seller.call("/v1/export");
    const reader = response.body!.getReader();
    await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 1_400));
    api?.destroy();

    const readToTheEnd = async () => {
      while (!(await reader.read()).done);
    };
    await expect(readToTheEnd()).rejects.toThrow();
    expect(owed(seller.gate)).toBe(PRICE);
  });

  // The other way round. Otherwise reading all but the last byte of every answer would be free.
  it("keeps the charge when it is the caller who hangs up, and stops the API's work", async () => {
    let stopped = false;
    const seller = await sellerWith((_request, response) => {
      response.on("close", () => (stopped = true));
      response.write("the first half");
    });

    const response = await seller.call("/v1/report");
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();

    await until(() => stopped);
    expect(owed(seller.gate)).toBe(PRICE);
  });

  it("sends a paged list's next link back through the gate, so the next page can be bought too", async () => {
    let address = "";
    const seller = await sellerWith((request, response) => {
      address = `http://${request.headers.host}`;
      const page = Number(new URL(request.url ?? "/", address).searchParams.get("page") ?? "1");
      const next = page < 3 ? `${address}/v1/users?page=${page + 1}` : null;
      const body = JSON.stringify({ page, next });
      response.setHeader("content-type", "application/json");
      response.setHeader("content-length", Buffer.byteLength(body));
      if (next !== null) response.setHeader("link", `<${next}>; rel="next"`);
      response.end(body);
    });

    const pages: number[] = [];
    let next: string | null = "/v1/users";
    while (next !== null) {
      const response = await seller.call(next.replace(seller.url, ""));
      const answer = (await response.json()) as { page: number; next: string | null };
      if (answer.next !== null) expect(response.headers.get("link")).toBe(`<${answer.next}>; rel="next"`);
      pages.push(answer.page);
      next = answer.next;
      expect(next ?? "").not.toContain(address);
    }

    expect(pages).toEqual([1, 2, 3]);
    expect(owed(seller.gate)).toBe(3n * PRICE);
  });

  it("leaves the body as the API wrote it when the seller turns link rewriting off", async () => {
    let body = "";
    const seller = await sellerWith(
      (request, response) => {
        body = JSON.stringify({ next: `http://${request.headers.host}/v1/users?page=2` });
        response.setHeader("content-type", "application/json");
        response.end(body);
      },
      { rewriteLinks: false },
    );

    expect(await (await seller.call("/v1/users")).text()).toBe(body);
  });

  it("hands a redirect over, and charges for the answer at the end of it once", async () => {
    const seller = await sellerWith((request, response) => {
      if (request.url === "/v1/latest") {
        response.statusCode = 302;
        response.setHeader("location", "/v1/reports/9");
        response.end();
      } else response.end(`report ${request.url}`);
    });

    const first = await seller.call("/v1/latest");
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe(`${seller.url}/v1/reports/9`);
    expect(owed(seller.gate)).toBe(0n);

    const second = await seller.call("/v1/reports/9");
    expect(await second.text()).toBe("report /v1/reports/9");
    expect(owed(seller.gate)).toBe(PRICE);
  });

  it("gives the charge back when the API dies partway through an answer whose links it is changing", async () => {
    let api: ServerResponse | undefined;
    const seller = await sellerWith((_request, response) => {
      api = response;
      response.setHeader("content-type", "application/json");
      response.write('{"rows":[1, 2, ');
    });

    const response = await seller.call("/v1/report");
    expect(owed(seller.gate)).toBe(PRICE);
    api?.destroy();

    await expect(response.text()).rejects.toThrow();
    expect(owed(seller.gate)).toBe(0n);
  });

  it("serves a client that waits for 100-continue, as curl does before a large body", async () => {
    const seller = await sellerWith((request, response) => {
      request.resume();
      request.on("end", () => response.end("ok"));
    });
    const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: seller.url });
    const request = await client.sign(`${seller.url}/v1/upload`, { method: "POST", body: "data" });

    const status = await new Promise<number | undefined>((resolve, reject) => {
      const outgoing = httpRequest(request.url, {
        method: "POST",
        headers: { ...request.headers, expect: "100-continue", "content-length": 4 },
      });
      outgoing.on("continue", () => outgoing.end("data"));
      outgoing.on("response", (response) => resolve(response.resume().statusCode));
      outgoing.on("error", reject);
      outgoing.flushHeaders();
    });

    expect(status).toBe(200);
  });
});

describe("the body limit", () => {
  it("is the seller's to raise or lower", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url);
    port.use(gate, { maxBodyBytes: 10 });
    const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: port.url });

    expect((await client.fetch(`${port.url}/rpc`, { method: "POST", body: "0123456789" })).status).toBe(200);
    expect((await client.fetch(`${port.url}/rpc`, { method: "POST", body: "0123456789x" })).status).toBe(413);
    expect(owed(gate)).toBe(PRICE);
  });
});

describe("the state file", () => {
  it("round trips", async () => {
    const path = await statePath();
    await saveState(path, { ...EMPTY_STATE, vault: VAULT, apiId: "3", unsettled: { "7": "1000" } });

    expect(await loadState(path, VAULT, 3n)).toEqual({
      version: STATE_VERSION,
      vault: VAULT,
      apiId: "3",
      reported: {},
      unsettled: { "7": "1000" },
      nonces: [],
    });
  });

  it("starts clean when there is no file", async () => {
    expect(await loadState(await statePath(), VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });

  // A kill during a write. Starting clean loses usage, which costs the seller, but it never
  // charges a buyer for calls that were not served.
  it("starts clean on a truncated file rather than guessing", async () => {
    const path = await statePath();
    await writeFile(path, '{"version":1,"apiId":"3","unse', "utf8");

    expect(await loadState(path, VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });

  it("starts clean on an older version", async () => {
    const path = await statePath();
    await writeFile(path, JSON.stringify({ ...EMPTY_STATE, version: 0, vault: VAULT, apiId: "3" }), "utf8");

    expect(await loadState(path, VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });

  // Listings and sessions count from 1 on every vault, so session 7 of listing 3 is someone else on another one.
  it("starts clean on a file from another listing or another vault", async () => {
    const path = await statePath();
    await saveState(path, { ...EMPTY_STATE, vault: VAULT, apiId: "3", unsettled: { "7": "1000" } });

    const other = "0x00000000000000000000000000000000000000A1";
    expect(await loadState(path, other, 3n)).toEqual({ ...EMPTY_STATE, vault: other, apiId: "3" });
    expect(await loadState(path, VAULT, 4n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "4" });
    expect((await loadState(path, VAULT.toLowerCase(), 3n)).unsettled).toEqual({ "7": "1000" });
  });

  it("starts clean on amounts that are not decimal, which could carry anything", async () => {
    const path = await statePath();
    await writeFile(
      path,
      JSON.stringify({ ...EMPTY_STATE, vault: VAULT, apiId: "3", unsettled: { "7": "0x10" } }),
      "utf8",
    );

    expect(await loadState(path, VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });
});
