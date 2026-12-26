import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INFO_BYTES, MOST_SAMPLE, MOST_WORDS, askSite } from "@nullfetch/client";
import { afterEach, describe, expect, it } from "vitest";
import { checkDescription } from "../src/description.ts";
import { createGate } from "../src/gate.ts";
import type { GateOptions } from "../src/gate.ts";
import { parseRoutes } from "../src/routes.ts";
import { checkInfoPage, closeServer, createSellerHandler } from "../src/server.ts";
import type { SellerIdentity } from "../src/server.ts";
import { API_ID, CHAIN_ID, PRICE, VAULT, fakeSource, makeClient, makeSession } from "./helpers.ts";

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

/** The gate as a seller runs it, in front of an API that answers with the path it was asked for. */
async function seller(
  options: Partial<GateOptions> = {},
  price: () => Promise<bigint> = async () => PRICE,
  over: Partial<SellerIdentity> = {},
) {
  let handler: ReturnType<typeof createSellerHandler> | undefined;
  const server = createServer((request, response) => handler?.(request, response));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const gate = await createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: url,
    upstreamUrl: "https://api.example.com",
    routes: ["GET /v1/*"],
    sessions: fakeSource([makeSession()]),
    statePath: join(await mkdtemp(join(tmpdir(), "nf-server-")), "state.json"),
    fetch: (async (address: string) => new Response(address)) as unknown as typeof globalThis.fetch,
    ...options,
  });
  const listing = {
    apiId: API_ID,
    chainId: CHAIN_ID,
    vault: VAULT,
    price,
    docsUrl: "https://docs.example.com",
    appUrl: "https://app.example.com",
    ...over,
  };
  handler = createSellerHandler({ gate, address: { trustedHops: 0 }, ...listing });
  const client = makeClient({ now: () => Math.floor(Date.now() / 1000), origin: url });
  return { url, gate, client, listing };
}

describe("a gate in front of any API", () => {
  it("sells the routes on its list and refuses the rest", async () => {
    const { url, gate, client } = await seller();

    const served = await client.fetch(`${url}/v1/users/42?full=1`);
    expect(await served.text()).toBe("https://api.example.com/v1/users/42?full=1");

    const refused = await client.fetch(`${url}/admin`);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: "route_not_served" });
    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });

  // The agent console and the Routing Report ask whichever seller they were given for this one, so
  // a gate without it would leave a buyer unable to check that their calls are routed.
  it("answers its free endpoints itself, unsigned and unmetered", async () => {
    const { url, gate } = await seller();

    expect(await (await fetch(`${url}/nf/whoami`)).json()).toMatchObject({ source: "127.0.0.1" });
    const health = await (await fetch(`${url}/nf/healthz`)).json();
    expect(health).toEqual({
      ok: true,
      apiId: "3",
      chainId: CHAIN_ID,
      sessions: 1,
      takingCalls: true,
      secondsBehindChain: 0,
    });
    expect((await fetch(`${url}/nf/whoami`, { method: "POST" })).status).toBe(405);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  // A host that restarted it for this would only make it worse, because a gate reads the chain to start.
  it("says it is taking no calls while the chain cannot be read, and is still healthy", async () => {
    const source = fakeSource([makeSession()]);
    source.lastBlock = Math.floor(Date.now() / 1000) - 300;
    const { url, gate, client } = await seller({ sessions: source });

    const refused = await client.fetch(`${url}/v1/users/42`);
    expect([refused.status, await refused.json()]).toEqual([503, { error: "chain_unavailable" }]);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);

    const answer = await fetch(`${url}/nf/healthz`);
    expect(answer.status).toBe(200);
    const health = (await answer.json()) as { ok: boolean; takingCalls: boolean; secondsBehindChain: number };
    expect(health).toMatchObject({ ok: true, takingCalls: false });
    expect(health.secondsBehindChain).toBeGreaterThanOrEqual(300);
    expect(health.secondsBehindChain).toBeLessThan(310);
    expect(await (await fetch(`${url}/nf/info`)).json()).toMatchObject({ takingCalls: false });
  });

  it("tells anyone what is on sale and what it costs, before they open a session", async () => {
    const { url, gate } = await seller({
      routes: ["GET /v1/*", "POST /v1/search x5"],
      upstreamHeaders: { "x-key": "k" },
    });

    const response = await fetch(`${url}/nf/info`);

    expect(await response.json()).toEqual({
      origin: url,
      description: null,
      limits: null,
      docs: "https://docs.example.com",
      listing: { chainId: CHAIN_ID, vault: VAULT, apiId: "3" },
      routes: [
        { method: "GET", path: "/v1/*", price: "0.001 cUSDC", units: 1 },
        { method: "POST", path: "/v1/search", price: "0.005 cUSDC", units: 5 },
      ],
      examples: [],
      notCharged: "4xx and 5xx",
      maxBodyBytes: 1_048_576,
      takingCalls: true,
      apiLearnsWhoIsCalling: false,
      takesX402: false,
      signsReceipts: false,
    });
    expect((await fetch(`${url}/nf/info`, { method: "POST" })).status).toBe(405);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  // What the web app and the agent tools go by when they tell a seller from a copy of one.
  it("names its own listing in a way that can be checked against the chain", async () => {
    const { url } = await seller({ routes: ["POST /v1/search x5"] });

    const info = await askSite(url);

    expect(info).toMatchObject({
      listing: { chainId: CHAIN_ID, vault: VAULT, apiId: 3n },
      routes: [{ method: "POST", path: "/v1/search", units: 5 }],
      docs: "https://docs.example.com/",
    });
  });

  // The gate checks the seller's words at the start and the readers check them again. If the two ever disagree, a
  // seller would be told all is well while buyers see less.
  it("says what the API does and how to call it, and every reader gets the whole of it", async () => {
    const routes = ["GET /v1/*", "POST /v1/search x5"];
    const longest = (most: number) => "é".repeat(most);
    const about = checkDescription(
      {
        description: longest(MOST_WORDS),
        limits: longest(MOST_WORDS),
        examples: [
          {
            description: longest(MOST_WORDS),
            request: `GET /v1/${"a".repeat(MOST_WORDS - "GET /v1/".length)}`,
            answer: longest(MOST_SAMPLE),
          },
          { description: "Search.", request: "POST /v1/search", body: { name: "San" }, answer: ["San Juan"] },
        ],
      },
      parseRoutes(routes),
    );
    const { url } = await seller({ routes }, undefined, { about, maxBodyBytes: 5_000 });

    expect(await askSite(url)).toMatchObject({
      description: longest(MOST_WORDS),
      limits: longest(MOST_WORDS),
      examples: [
        { ...about.examples[0], units: 1 },
        {
          description: "Search.",
          method: "POST",
          path: "/v1/search",
          units: 5,
          headers: { "content-type": "application/json" },
          body: '{\n  "name": "San"\n}',
          answer: '[\n  "San Juan"\n]',
        },
      ],
      maxBodyBytes: 5_000,
    });
    // An agent gets the JSON to send as JSON, with the price beside it.
    const { examples } = (await (await fetch(`${url}/nf/info`)).json()) as { examples: unknown[] };
    expect(examples[1]).toMatchObject({ body: { name: "San" }, price: "0.005 cUSDC" });
  });

  // It would be taken for a site that gives no answer, and the listing for a copy, with nothing to say why.
  it("does not start with a page too long for anyone to read", async () => {
    const routes = ["GET /v1/*"];
    const example = { description: "A long one.", request: "GET /v1/all", answer: "a".repeat(MOST_SAMPLE) };
    const about = (count: number) => checkDescription({ examples: Array(count).fill(example) }, parseRoutes(routes));
    const { gate, listing } = await seller({ routes });
    const identity = { gate, address: { trustedHops: 0 }, ...listing };

    expect(() => checkInfoPage({ ...identity, about: about(10) }, PRICE)).not.toThrow();
    expect(() => checkInfoPage({ ...identity, about: about(20) }, PRICE)).toThrow(
      new RegExp(`/nf/info would be \\d+ bytes, and buyers' programs read ${INFO_BYTES} at most`),
    );
  });

  it("says when errors cost money and when the API is told who is calling", async () => {
    const { url } = await seller({ chargeErrors: true, identifyBuyer: true });

    expect(await (await fetch(`${url}/nf/info`)).json()).toMatchObject({
      notCharged: "401 and 5xx",
      apiLearnsWhoIsCalling: true,
    });
  });

  it("says it cannot read the price rather than leaving it out", async () => {
    const { url } = await seller({}, async () => {
      throw new Error("rpc at https://rpc.example.com/secret-key failed");
    });

    const response = await fetch(`${url}/nf/info`);

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"error":"price_unavailable"}');
  });

  it("refuses everything else without a signature, the root included", async () => {
    const { url } = await seller();

    for (const path of ["/", "/v1/users", "/nf/other"]) {
      expect((await fetch(`${url}${path}`)).status, path).toBe(403);
    }
  });

  // Most of these are an agent or a person trying the address out.
  it("tells a caller that has never heard of NullFetch how to pay", async () => {
    const { url, gate } = await seller();

    const response = await fetch(`${url}/v1/users`, { method: "POST", body: "{}" });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "unknown_session",
      message: expect.stringContaining("approving an app"),
      prices: `${url}/nf/info`,
      approve: "https://app.example.com/#/buyer",
      docs: "https://docs.example.com",
      listing: { chainId: CHAIN_ID, vault: VAULT, apiId: "3" },
    });
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  it("tells a caller that claims a session the code and nothing else", async () => {
    const { url, client } = await seller();
    const signed = await client.sign(`${url}/v1/users`);

    const claims: Record<string, string>[] = [
      { "x-nf-session": "7" },
      { "x-nf-session": "999" },
      { "x-nf-sig": "0x00" },
      { ...signed.headers, "x-nf-nonce": `0x${"00".repeat(16)}` },
    ];
    for (const headers of claims) {
      const body = (await (await fetch(`${url}/v1/users`, { headers })).json()) as object;
      expect(Object.keys(body), JSON.stringify(headers)).toEqual(["error"]);
    }
  });
});

describe("shutting down", () => {
  // A host kills the process a few seconds after asking it to stop, and the usage this gate has
  // metered is written after the server closes. One open stream must not be able to prevent that.
  it("does not wait for a stream that never ends", async () => {
    const server = createServer((_request, response) => void response.write("data: 1\n\n"));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const open = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);

    const started = Date.now();
    await closeServer(server, 50);

    expect(Date.now() - started).toBeLessThan(2_000);
    await expect(open.text()).rejects.toThrow();
  });

  it("lets an answer that is nearly done finish", async () => {
    const server = createServer((_request, response) => {
      response.write("first ");
      setTimeout(() => response.end("last"), 50);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const open = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);

    const [text] = await Promise.all([open.text(), closeServer(server, 2_000)]);

    expect(text).toBe("first last");
  });
});
