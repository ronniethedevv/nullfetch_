import { mkdtemp } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNullFetchClient } from "@nullfetch/client";
import { createGate } from "@nullfetch/gate/src/gate.ts";
import type { GateOptions } from "@nullfetch/gate/src/gate.ts";
import { createSellerHandler } from "@nullfetch/gate/src/server.ts";
import { NymError } from "@nullfetch/nym/src/errors.ts";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { createHelper } from "../src/helper.ts";
import type { Call } from "../src/helper.ts";
import { createGuard, inMemory, openDayBook } from "../src/limits.ts";
import type { Limits } from "../src/limits.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const VAULT = "0x1111111111111111111111111111111111111111" as const;
const LISTING = { apiId: 3n, chainId: 97, vault: VAULT };

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

async function listen(): Promise<{ url: string; use(handler: Handler): void; stop(): void }> {
  let handler: Handler | undefined;
  const server = createServer((request, response) => handler?.(request, response));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    use: (value) => void (handler = value),
    stop: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

/** An API, a real gate in front of it, and the helper in front of that, each on its own port. */
async function setUp(
  api: Handler,
  options: Partial<GateOptions> = {},
  setAside = 100_000n,
  limits: Limits = {},
  openWay?: () => Promise<void>,
) {
  const behind = await listen();
  const received: { url: string; headers: IncomingHttpHeaders }[] = [];
  behind.use((request, response) => {
    received.push({ url: `${request.method} ${request.url}`, headers: request.headers });
    api(request, response);
  });

  const seller = await listen();
  const session = {
    sessionId: 7n,
    buyer: "0x2222222222222222222222222222222222222222" as const,
    apiId: LISTING.apiId,
    sessionKey: privateKeyToAccount(KEY).address,
    pricePerCall: 1_000n,
    expiresAt: 4_000_000_000n,
    revokedAt: 0n,
    closed: false,
    setAside,
    spent: 0n,
    dailyLimit: setAside,
    dayCeiling: setAside,
    day: 0,
  };
  const gate = await createGate({
    ...LISTING,
    publicOrigin: seller.url,
    upstreamUrl: behind.url,
    sessions: { snapshot: async () => [session], lastBlockTime: () => Date.now() / 1000 },
    statePath: join(await mkdtemp(join(tmpdir(), "nf-helper-")), "state.json"),
    ...options,
  });
  seller.use(createSellerHandler({ gate, address: { trustedHops: 0 }, ...LISTING, price: async () => 1_000n }));

  const local = await listen();
  const calls: Call[] = [];
  const client = createNullFetchClient({ session: `7:${KEY}`, origin: seller.url, chainId: 97, vault: VAULT });
  const keptBack: string[] = [];
  const guard = createGuard({ limits, days: openDayBook(inMemory()) });
  local.use(
    createHelper({
      client,
      origin: local.url,
      openWay,
      hold: (call) => guard.hold({ ...call, origin: client.origin, pricePerCall: session.pricePerCall }),
      onCall: (call) => calls.push(call),
      onKeptBack: (header) => keptBack.push(header),
    }),
  );

  return { url: local.url, seller, received, calls, keptBack, owed: () => gate.ledger.usageOf(7n).unsettled };
}

/** Sends exactly the headers given, which `fetch` will not do for some of the ones that matter here. */
function raw(url: string, headers: Record<string, string>, method = "GET", path?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const outgoing = httpRequest(url, { method, headers, ...(path === undefined ? {} : { path }) }, (answer) => {
      let body = "";
      answer.on("data", (chunk) => (body += chunk));
      answer.on("end", () => resolve({ status: answer.statusCode ?? 0, body }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

describe("a tool that only knows the address", () => {
  it("gets a paid answer, with its method, path, query, headers and body kept", async () => {
    const helper = await setUp((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => response.end(`${request.method} ${request.url} ${Buffer.concat(chunks)}`));
    });

    const response = await fetch(`${helper.url}/v1/search?q=a%20b`, {
      method: "PUT",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-request-id": "42" },
      body: "a=1&b=2",
    });

    expect(await response.text()).toBe("PUT /v1/search?q=a%20b a=1&b=2");
    expect(helper.received[0]?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(helper.received[0]?.headers["x-request-id"]).toBe("42");
    expect(response.headers.get("x-nf-charged")).toBe("1");
    expect(helper.owed()).toBe(1_000n);
    expect(helper.calls).toEqual([{ method: "PUT", path: "/v1/search", status: 200, units: 1 }]);
  });

  it("can send bytes that are not text", async () => {
    const helper = await setUp((request, response) => void request.pipe(response));
    const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256);

    const response = await fetch(`${helper.url}/v1/upload`, { method: "POST", body: bytes });

    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  // Its next request goes wherever the last answer pointed. The gate's own address would refuse it,
  // because only what comes through here is signed.
  it("can follow the links and redirects in an answer, each one paid for", async () => {
    const helper = await setUp((request, response) => {
      const self = `http://${request.headers.host}`;
      if (request.url === "/v1/latest") {
        response.writeHead(302, { location: `${self}/v1/users?page=1` }).end();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.setHeader("link", `<${self}/v1/users?page=2>; rel="next"`);
      response.end(JSON.stringify({ next: `${self}/v1/users?page=2` }));
    });

    const first = await fetch(`${helper.url}/v1/latest`);
    expect(first.url).toBe(`${helper.url}/v1/users?page=1`);
    expect(first.headers.get("link")).toBe(`<${helper.url}/v1/users?page=2>; rel="next"`);
    const { next } = (await first.json()) as { next: string };
    expect(next).toBe(`${helper.url}/v1/users?page=2`);
    expect((await fetch(next)).status).toBe(200);
    expect(helper.owed()).toBe(2_000n);
  });

  it("gets a stream as it arrives", async () => {
    let api: ServerResponse | undefined;
    const helper = await setUp((_request, response) => {
      api = response;
      response.setHeader("content-type", "text/event-stream");
      response.flushHeaders();
    });

    const reader = (await fetch(`${helper.url}/v1/events`)).body!.getReader();
    api?.write("data: 1\n\n");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
    api?.end("data: 2\n\n");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 2\n\n");
  });

  it("stops the seller's work when it hangs up", async () => {
    let stopped = false;
    const helper = await setUp((_request, response) => {
      response.on("close", () => (stopped = true));
      response.write("the first half");
    });

    const reader = (await fetch(`${helper.url}/v1/report`)).body!.getReader();
    await reader.read();
    await reader.cancel();

    await expect.poll(() => stopped).toBe(true);
  });

  it("can read the prices for free", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"), { routes: ["GET /v1/* x3"] });

    const info = (await (await fetch(`${helper.url}/nf/info`)).json()) as { origin: string; routes: unknown };

    expect(info.origin).toBe(helper.url);
    expect(info.routes).toEqual([{ method: "GET", path: "/v1/*", price: "0.003 cUSDC", units: 3 }]);
    expect(helper.owed()).toBe(0n);
    expect(helper.calls[0]?.units).toBe(0);
  });
});

describe("what stays on this machine", () => {
  // A tool written for one service sends the key it has for that service to whatever address it is
  // given. Here that is another company.
  it("is any key the tool was going to sign in with, and whatever it claims about the session", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"));

    await fetch(`${helper.url}/v1/a`, {
      headers: {
        authorization: "Bearer sk-the-buyers-own-key",
        "x-api-key": "sk-the-buyers-own-key",
        cookie: "session=sk-the-buyers-own-key",
        "x-nf-session": "1",
        "x-nf-buyer": "0xdead",
      },
    });

    const { headers } = helper.received[0]!;
    expect(JSON.stringify(headers)).not.toContain("sk-the-buyers-own-key");
    expect(Object.keys(headers).filter((name) => name.startsWith("x-nf-"))).toEqual([]);
  });

  it("is a key under whatever name a service gives it, and says once which names stayed", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"));
    const names = [
      "x-rapidapi-key",
      "ocp-apim-subscription-key",
      "x-functions-key",
      "apca-api-key-id",
      "apikey",
      "x-auth-token",
      "x-auth-email",
      "x-amz-security-token",
      "x-shopify-access-token",
      "private-token",
      "client-secret",
      "x_api_key",
      "openai-organization",
    ];
    const headers = Object.fromEntries(names.map((name) => [name, "sk-the-buyers-own-key"]));

    await raw(`${helper.url}/v1/a`, headers);
    await raw(`${helper.url}/v1/a`, headers);

    for (const { headers: sent } of helper.received) {
      expect(JSON.stringify(sent)).not.toContain("sk-the-buyers-own-key");
    }
    expect(helper.keptBack.sort()).toEqual([...names].sort());
  });

  it("is not anything else the tool sends", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"));
    const kept = {
      accept: "text/csv",
      "idempotency-key": "order-7",
      "x-author": "Ada",
      "x-authors-note": "hello",
      "mcp-session-id": "42",
      "anthropic-version": "2023-06-01",
    };

    await raw(`${helper.url}/v1/a`, kept);

    expect(helper.received[0]?.headers).toMatchObject(kept);
    expect(helper.keptBack).toEqual([]);
  });

  it("is the session key, whatever is asked for", async () => {
    const helper = await setUp((_request, response) => void response.writeHead(500).end("broken"));

    for (const path of ["/", "/nf/info", "/v1/a", "/.env"]) {
      const response = await fetch(`${helper.url}${path}`);
      expect(`${JSON.stringify([...response.headers])}${await response.text()}`, path).not.toContain(KEY.slice(2, 20));
    }
  });
});

describe("who is turned away", () => {
  const free = async (headers: Record<string, string>, method = "GET", path?: string) => {
    const helper = await setUp((_request, response) => void response.end("ok"));
    const answer = await raw(`${helper.url}/v1/a`, headers, method, path);
    expect(helper.received).toEqual([]);
    expect(helper.owed()).toBe(0n);
    return answer;
  };

  // The page cannot read the answer, but by then the call has been paid for.
  it("is any web page, however it sends the request", async () => {
    const pages: Record<string, string>[] = [
      { origin: "https://evil.example" },
      { origin: "null" },
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" },
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "same-origin" },
      // A link in an email or a document, which looks the same as an address someone typed.
      { "sec-fetch-site": "none", "sec-fetch-mode": "navigate" },
      { referer: "https://evil.example/page" },
      { referer: "not an address" },
    ];
    for (const headers of pages) {
      const answer = await free(headers);
      expect(answer.status, JSON.stringify(headers)).toBe(403);
      expect(JSON.parse(answer.body).error).toBe("browser_refused");
    }
    expect((await free({ origin: "https://evil.example" }, "OPTIONS")).status).toBe(403);
    expect((await free({ origin: "https://evil.example" }, "POST")).status).toBe(403);
  });

  it("is a page whose own domain name has been pointed at this machine", async () => {
    for (const host of ["evil.example", "evil.example:8402", "127.0.0.1.evil.example", "192.168.1.5:8402", "[::2]"]) {
      const answer = await free({ host });
      expect(answer.status, host).toBe(403);
      expect(JSON.parse(answer.body).error).toBe("wrong_host");
    }
  });

  it("is a program that has this down as its proxy", async () => {
    const answer = await free({}, "GET", "http://example.com/v1/a");
    expect(answer.status).toBe(400);
    expect(JSON.parse(answer.body).error).toBe("not_a_proxy");
  });

  it("is not someone who opens the prices in their browser, or a program that calls it localhost", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"));
    const port = new URL(helper.url).port;
    expect((await raw(`${helper.url}/nf/info`, { "sec-fetch-site": "none" })).status).toBe(200);
    expect((await raw(`${helper.url}/v1/a`, { host: `localhost:${port}` })).status).toBe(200);
    expect((await raw(`${helper.url}/v1/a`, { referer: `${helper.url}/v1/b` })).status).toBe(200);
  });
});

describe("when it does not work", () => {
  it("says what to do about a refusal by the gate", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"), { routes: ["GET /v1/*"] }, 1_000n);

    const unsold = await fetch(`${helper.url}/admin`);
    expect(unsold.status).toBe(404);
    expect(await unsold.json()).toEqual({
      error: "route_not_served",
      message: expect.stringMatching(/does not sell that method and path/),
    });

    expect((await fetch(`${helper.url}/v1/a`)).status).toBe(200);
    const spent = await fetch(`${helper.url}/v1/a`);
    expect(spent.status).toBe(402);
    expect(await spent.json()).toMatchObject({ error: "allowance_exhausted", message: expect.any(String) });
    expect(helper.calls.map((call) => call.units)).toEqual(["refused", 1, "refused"]);
  });

  it("passes on the API's own error exactly as it was, even one that looks like a refusal", async () => {
    const body = '{"error":"replay","detail":"the API said this"}';
    const helper = await setUp((_request, response) => {
      response.writeHead(404, { "content-type": "application/json" }).end(body);
    });

    const response = await fetch(`${helper.url}/v1/a`);

    expect(response.status).toBe(404);
    expect(await response.text()).toBe(body);
    expect(helper.calls[0]?.units).toBe(0);
  });

  // The seller is a stranger, and this runs on the buyer's own machine.
  it("does not hold a seller's error in memory, however long it is", async () => {
    const helper = await setUp(() => undefined);
    let wrote = 0;
    let stopped = false;
    helper.seller.use((_request, response) => {
      response.on("close", () => (stopped = true));
      response.writeHead(404, { "content-type": "application/json" });
      const more = () => {
        while (!stopped && response.write(Buffer.alloc(1_000_000, 32))) wrote += 1_000_000;
        wrote += 1_000_000;
        if (!stopped) response.once("drain", more);
      };
      more();
    });

    const response = await fetch(`${helper.url}/v1/a`);
    const reader = response.body!.getReader();
    expect(response.status).toBe(404);
    expect((await reader.read()).value?.byteLength).toBeGreaterThan(0);
    // Nothing more is read, so what the sockets hold is all that can be on its way.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(wrote).toBeLessThan(40_000_000);
    await reader.cancel();
  });

  it("passes on the whole of a long error from the seller", async () => {
    const helper = await setUp(() => undefined);
    const page = `<html>${"x".repeat(50_000)}</html>`;
    helper.seller.use((_request, response) => void response.writeHead(503).end(page));

    const response = await fetch(`${helper.url}/v1/a`);

    expect(response.status).toBe(503);
    expect(await response.text()).toBe(page);
  });

  // It may have been served and charged. Some SDKs send a failed call again unless told not to.
  it("does not send a call again when the seller goes quiet, and tells the tool not to either", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"));
    helper.seller.stop();

    const response = await fetch(`${helper.url}/v1/a`);

    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toMatchObject({ error: "seller_unreachable" });
    expect(helper.calls).toEqual([{ method: "GET", path: "/v1/a", status: undefined, units: "unclear" }]);
  });

  it("does not call it free when the answer leaves out what it cost", async () => {
    const helper = await setUp(() => undefined);
    for (const status of [200, 404, 504]) {
      helper.seller.use((_request, response) => void response.writeHead(status).end("from something in between"));
      expect((await fetch(`${helper.url}/v1/a`)).status).toBe(status);
    }

    expect(helper.calls.map(({ status, units }) => [status, units])).toEqual([
      [200, "unclear"],
      [404, "unclear"],
      [504, "unclear"],
    ]);
  });

  it("counts nothing for a call that never left", async () => {
    const helper = await setUp((_request, response) => void response.end("ok"));

    // The client signs a method of letters only.
    const { status } = await raw(`${helper.url}/v1/a`, {}, "M-SEARCH");

    expect(status).toBe(400);
    expect(helper.received).toEqual([]);
    expect(helper.calls).toEqual([]);
  });

  it("breaks off when the API does, rather than passing half an answer as a whole one", async () => {
    let api: ServerResponse | undefined;
    const helper = await setUp((_request, response) => {
      api = response;
      response.write("the first half");
    });

    const response = await fetch(`${helper.url}/v1/a`);
    api?.destroy();

    await expect(response.text()).rejects.toThrow();
    expect(helper.owed()).toBe(0n);
  });
});

describe("a limit the buyer set", () => {
  const ok: Handler = (_request, response) => response.end("ok");

  it("holds back a call that costs too much, and tells the tool not to try again", async () => {
    const helper = await setUp(ok, { routes: ["GET /v1/*", "GET /v1/report x5"] }, 100_000n, { perCall: 4_000n });

    const response = await fetch(`${helper.url}/v1/report?day=1`);

    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toEqual({
      error: "over_limit",
      message: "That call costs 0.005 cUSDC, and the most one call may cost here is 0.004 cUSDC. Nothing was sent.",
    });
    expect(helper.received).toEqual([]);
    expect(helper.calls).toEqual([{ method: "GET", path: "/v1/report", status: undefined, units: "held" }]);
    expect((await fetch(`${helper.url}/v1/a`)).status).toBe(200);
  });

  it("stops a loop at the day's limit, and does not count what was free", async () => {
    const helper = await setUp(
      (request, response) => response.writeHead(request.url === "/missing" ? 404 : 200).end(),
      {},
      100_000n,
      { perDay: 3_000n },
    );
    for (let count = 0; count < 5; count += 1) await fetch(`${helper.url}/missing`);

    const statuses = await Promise.all(
      Array.from({ length: 10 }, async () => (await fetch(`${helper.url}/v1/a`)).status),
    );

    expect(statuses.filter((status) => status === 200)).toHaveLength(3);
    expect(statuses.filter((status) => status === 403)).toHaveLength(7);
    expect(helper.owed()).toBe(3_000n);
  });

  it("does not count a call the gate refused", async () => {
    const helper = await setUp(ok, { routes: ["GET /v1/*", "GET /v1/report x5"] }, 1_000n, { perDay: 6_000n });
    for (let count = 0; count < 3; count += 1) expect((await fetch(`${helper.url}/v1/report`)).status).toBe(402);

    expect((await fetch(`${helper.url}/v1/a`)).status).toBe(200);
  });
});

describe("through the mixnet", () => {
  it("opens the way before anything paid is sent", async () => {
    const sent: number[] = [];
    const helper = await setUp(
      (_request, response) => response.end("hello"),
      {},
      100_000n,
      {},
      async () => {
        sent.push(helper.received.length);
      },
    );
    expect(await (await fetch(`${helper.url}/v1/a`)).text()).toBe("hello");
    expect(sent).toEqual([0]);
    expect(helper.calls).toMatchObject([{ status: 200, units: 1 }]);
  });

  it("sends nothing when there is no way, and says that it can be tried again", async () => {
    const helper = await setUp(
      (_request, response) => response.end("hello"),
      {},
      100_000n,
      {},
      async () => {
        throw new NymError("seller_not_reached", "The paid call was not sent and nothing was charged.");
      },
    );
    const answer = await fetch(`${helper.url}/v1/a`);
    expect(answer.status).toBe(503);
    expect(answer.headers.get("x-should-retry")).toBeNull();
    expect(await answer.json()).toEqual({
      error: "mixnet_unavailable",
      message: "The paid call was not sent and nothing was charged.",
    });
    expect(helper.received).toEqual([]);
    expect(helper.owed()).toBe(0n);
    expect(helper.calls).toEqual([{ method: "GET", path: "/v1/a", status: undefined, units: "unsent" }]);
  });
});
