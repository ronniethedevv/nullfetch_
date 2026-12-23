import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGate } from "../src/gate.ts";
import { closeServer, createSellerHandler } from "../src/server.ts";
import { API_ID, CHAIN_ID, PRICE, VAULT, fakeSource, makeClient, makeSession } from "./helpers.ts";

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

/** The gate as a seller runs it, in front of an API that answers with the path it was asked for. */
async function seller() {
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
  });
  handler = createSellerHandler({ gate, address: { trustedHops: 0 }, apiId: API_ID, chainId: CHAIN_ID });
  const client = makeClient({ now: () => Math.floor(Date.now() / 1000) });
  return { url, gate, client };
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
  it("answers its two free endpoints itself, unsigned and unmetered", async () => {
    const { url, gate } = await seller();

    expect(await (await fetch(`${url}/nf/whoami`)).json()).toMatchObject({ source: "127.0.0.1" });
    const health = await (await fetch(`${url}/nf/healthz`)).json();
    expect(health).toEqual({ ok: true, apiId: "3", chainId: CHAIN_ID, sessions: 1 });
    expect((await fetch(`${url}/nf/whoami`, { method: "POST" })).status).toBe(405);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  it("refuses everything else without a signature, the root included", async () => {
    const { url } = await seller();

    for (const path of ["/", "/v1/users", "/nf/other"]) {
      expect((await fetch(`${url}${path}`)).status, path).toBe(403);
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
