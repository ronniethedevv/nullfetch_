import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_BODY_BYTES, createRequestHandler } from "../src/adapter.ts";
import { createGate } from "../src/gate.ts";
import type { Gate } from "../src/gate.ts";
import { EMPTY_STATE, STATE_VERSION, loadState, saveState } from "../src/state.ts";
import { API_ID, CHAIN_ID, PRICE, VAULT, fakeSource, jsonResponse, makeClient, makeSession } from "./helpers.ts";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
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
async function openPort(): Promise<{ url: string; use: (gate: Gate) => void }> {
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
    use: (gate) => {
      handler = createRequestHandler(gate);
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

    const client = makeClient({ now: () => Math.floor(Date.now() / 1000) });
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

    const client = makeClient({ now: () => Math.floor(Date.now() / 1000) });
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

    const client = makeClient({ now: () => Math.floor(Date.now() / 1000) });
    const request = await client.sign(`${port.url}/rpc`, { method: "POST", body: "{}" });
    await fetch(request.url, { method: "POST", headers: request.headers, body: "{}" });

    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });
});

describe("the state file", () => {
  it("round trips", async () => {
    const path = await statePath();
    await saveState(path, { ...EMPTY_STATE, apiId: "3", unsettled: { "7": "1000" } });

    expect(await loadState(path, 3n)).toEqual({
      version: STATE_VERSION,
      apiId: "3",
      reported: {},
      unsettled: { "7": "1000" },
      nonces: [],
    });
  });

  it("starts clean when there is no file", async () => {
    expect(await loadState(await statePath(), 3n)).toEqual({ ...EMPTY_STATE, apiId: "3" });
  });

  // A kill during a write. Starting clean loses usage, which costs the seller, but it never
  // charges a buyer for calls that were not served.
  it("starts clean on a truncated file rather than guessing", async () => {
    const path = await statePath();
    await writeFile(path, '{"version":1,"apiId":"3","unse', "utf8");

    expect(await loadState(path, 3n)).toEqual({ ...EMPTY_STATE, apiId: "3" });
  });

  it("starts clean on an older version", async () => {
    const path = await statePath();
    await writeFile(path, JSON.stringify({ ...EMPTY_STATE, version: 0, apiId: "3" }), "utf8");

    expect(await loadState(path, 3n)).toEqual({ ...EMPTY_STATE, apiId: "3" });
  });

  it("starts clean on amounts that are not decimal, which could carry anything", async () => {
    const path = await statePath();
    await writeFile(path, JSON.stringify({ ...EMPTY_STATE, apiId: "3", unsettled: { "7": "0x10" } }), "utf8");

    expect(await loadState(path, 3n)).toEqual({ ...EMPTY_STATE, apiId: "3" });
  });
});
