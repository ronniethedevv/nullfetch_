import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNullFetchClient, isGateErrorCode, unitsCharged } from "@nullfetch/client";
import type { NullFetchClient } from "@nullfetch/client";
import { createGate } from "@nullfetch/gate";
import type { Gate, SessionRecord } from "@nullfetch/gate";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoRequestHandler } from "../src/server.ts";

const SESSION_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const SESSION_ACCOUNT = privateKeyToAccount(SESSION_KEY);
const VAULT = "0x1111111111111111111111111111111111111111" as const;
const CHAIN_ID = 97;
const API_ID = 3n;
const PRICE = 1_000n;

const LISTING = { apiId: API_ID, chainId: CHAIN_ID, vault: VAULT, price: async () => 1_000n };

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: 7n,
    buyer: "0x2222222222222222222222222222222222222222",
    apiId: API_ID,
    sessionKey: SESSION_ACCOUNT.address,
    pricePerCall: PRICE,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86_400),
    revokedAt: 0n,
    closed: false,
    setAside: 10_000n,
    spent: 0n,
    dailyLimit: 10_000n,
    dayCeiling: 10_000n,
    day: 0,
    ...overrides,
  };
}

/**
 * Opens a loopback port before the gate exists.
 *
 * The signature covers the origin, port included, so the port has to be known before the client
 * signs anything and before the gate is told what its public origin is.
 */
async function openPort(): Promise<{
  url: string;
  use: (handler: ReturnType<typeof createDemoRequestHandler>) => void;
}> {
  let handler: ReturnType<typeof createDemoRequestHandler> | undefined;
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
  return { url: `http://127.0.0.1:${port}`, use: (value) => void (handler = value) };
}

async function gateFor(origin: string, upstream: typeof globalThis.fetch, sessions = [session()]): Promise<Gate> {
  return createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: origin,
    upstreamUrl: "https://upstream.example.com/rpc",
    sessions: { snapshot: async () => sessions, lastBlockTime: () => Date.now() / 1000 },
    statePath: join(await mkdtemp(join(tmpdir(), "nf-demo-")), "state.json"),
    fetch: upstream,
  });
}

function client(origin: string): NullFetchClient {
  return createNullFetchClient({ session: `7:${SESSION_KEY}`, origin, chainId: CHAIN_ID, vault: VAULT });
}

function rpcInit(method: string): { method: "POST"; body: string } {
  return { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) };
}

function upstreamAnswering(payload: unknown): typeof globalThis.fetch {
  return (async () =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof globalThis.fetch;
}

describe("the gated path", () => {
  it("serves a signed call and returns the upstream's answer", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({ jsonrpc: "2.0", id: 1, result: "0x1" }));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await client(port.url).fetch(`${port.url}/rpc`, rpcInit("eth_blockNumber"));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, result: "0x1" });
    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });

  it("refuses an unsigned call", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({ result: "0x1" }));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await fetch(`${port.url}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber" }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "unknown_session", prices: `${port.url}/nf/info` });
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  // How a client tells a refusal by the gate from an answer that happens to look like one.
  it("leaves out what a call cost when the gate refused it", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({ result: "0x1" }));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));
    const headers = [{}, { "x-nf-session": "8" }, { "x-nf-session": "7" }];

    for (const claim of headers) {
      const response = await fetch(`${port.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", ...claim },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber" }),
      });
      expect(isGateErrorCode(((await response.json()) as { error: unknown }).error)).toBe(true);
      expect(response.headers.has("x-nf-charged")).toBe(false);
    }
  });

  // The policy check runs before the gate, so a method this seller does not serve never reaches
  // the upstream and is never charged for.
  it("refuses a method it does not serve without metering it", async () => {
    const port = await openPort();
    const upstream = vi.fn(async (_url: unknown) => new Response("{}", { status: 200 }));
    const gate = await gateFor(port.url, upstream as unknown as typeof globalThis.fetch);
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await client(port.url).fetch(`${port.url}/rpc`, rpcInit("debug_traceTransaction"));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "method_not_allowed" });
    expect(unitsCharged(response, "/rpc")).toBe(0);
    expect(upstream.mock.calls.length).toBe(0);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  it("refuses a batch, which would be many calls for one price", async () => {
    const port = await openPort();
    const upstream = vi.fn(async (_url: unknown) => new Response("{}", { status: 200 }));
    const gate = await gateFor(port.url, upstream as unknown as typeof globalThis.fetch);
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await client(port.url).fetch(`${port.url}/rpc`, {
      method: "POST",
      body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "eth_blockNumber" }]),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "batch_not_supported" });
    expect(unitsCharged(response, "/rpc")).toBe(0);
    expect(upstream.mock.calls.length).toBe(0);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  it("refuses a GET on the gated path", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({}));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await fetch(`${port.url}/rpc`);

    expect(response.status).toBe(405);
    expect(unitsCharged(response, "/rpc")).toBe(0);
  });

  it("does not charge when the upstream fails", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, (async () => {
      throw new Error("upstream is down");
    }) as unknown as typeof globalThis.fetch);
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await client(port.url).fetch(`${port.url}/rpc`, rpcInit("eth_blockNumber"));

    expect(response.status).toBe(502);
    expect(unitsCharged(response, "/rpc")).toBe(0);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });
});

describe("the free endpoints", () => {
  it("reports health without any amounts", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({}));
    await gate.refresh();
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await fetch(`${port.url}/healthz`);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      apiId: "3",
      chainId: CHAIN_ID,
      sessions: 1,
      takingCalls: true,
      secondsBehindChain: 0,
    });
    expect(unitsCharged(response, "/healthz")).toBe(0);
    // The session's set-aside and what it has left stay inside the process: they are the buyer's.
    expect(JSON.stringify(body)).not.toContain("10000");
  });

  // Ungated on purpose: a Routing Report has to be producible before anyone has paid, or the
  // check that routing works would depend on the payment path working first.
  it("echoes the caller's own address back, truncated for a report", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({}));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await fetch(`${port.url}/nf/whoami`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ source: "127.0.0.1", truncated: "127.0.0.0/16", trustedHops: 0 });
  });

  it("answers unknown rather than trust a header the caller wrote", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({}));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 1 }, ...LISTING }));

    const response = await fetch(`${port.url}/nf/whoami`);

    // Configured for one proxy, reached directly: there is no entry the seller can vouch for.
    expect(await response.json()).toEqual({ source: null, truncated: null, trustedHops: 1 });
  });

  it("serves 404 for anything else", async () => {
    const port = await openPort();
    const gate = await gateFor(port.url, upstreamAnswering({}));
    port.use(createDemoRequestHandler({ gate, address: { trustedHops: 0 }, ...LISTING }));

    const response = await fetch(`${port.url}/`);

    expect(response.status).toBe(404);
  });
});
