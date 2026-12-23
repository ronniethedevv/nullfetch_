import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NF_HEADERS } from "@nullfetch/client";
import { GateRejection, GateStartupError } from "../src/errors.ts";
import { createGate } from "../src/gate.ts";
import type { GateOptions } from "../src/gate.ts";
import {
  API_ID,
  CHAIN_ID,
  ORIGIN,
  PRICE,
  SESSION_ACCOUNT,
  VAULT,
  fakeSource,
  jsonResponse,
  makeClient,
  makeSession,
  signed,
} from "./helpers.ts";

const NOW = 1_700_000_000;
const UPSTREAM = "https://upstream.example.com";

async function statePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "nf-gate-"));
  return join(directory, "state.json");
}

async function buildGate(overrides: Partial<GateOptions> = {}) {
  const sessions = overrides.sessions ?? fakeSource([makeSession()]);
  return createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: ORIGIN,
    upstreamUrl: UPSTREAM,
    sessions,
    statePath: await statePath(),
    now: () => NOW,
    fetch: (async () => jsonResponse({ ok: true })) as unknown as typeof globalThis.fetch,
    ...overrides,
  });
}

describe("startup", () => {
  it("refuses a zero vault, rather than serving nothing and looking like an outage", async () => {
    await expect(buildGate({ vault: "0x0000000000000000000000000000000000000000" })).rejects.toThrow(GateStartupError);
  });

  it("refuses an address that is not one", async () => {
    await expect(buildGate({ vault: "0xnope" as never })).rejects.toThrow(/not an address/);
  });

  it("refuses apiId 0, which the contract never issues", async () => {
    await expect(buildGate({ apiId: 0n })).rejects.toThrow(/ids start at 1/);
  });

  it("refuses a publicOrigin that carries a path or is not canonical", async () => {
    await expect(buildGate({ publicOrigin: "https://gate.example.com/rpc" })).rejects.toThrow(/exactly an origin/);
    await expect(buildGate({ publicOrigin: "not a url" })).rejects.toThrow(/must be a URL/);
  });

  it("loads only sessions of this gate's API", async () => {
    const sessions = fakeSource([makeSession(), makeSession({ sessionId: 8n, apiId: 99n })]);
    const gate = await buildGate({ sessions });

    expect(gate.session(7n)).toBeDefined();
    expect(gate.session(8n)).toBeUndefined();
  });

  it("ignores a session with nothing set aside, so empty sessions cannot fill the cache", async () => {
    const sessions = fakeSource([makeSession({ sessionId: 9n, setAside: 0n })]);
    const gate = await buildGate({ sessions });

    expect(gate.session(9n)).toBeUndefined();
  });

  it("drops a session the source stops reporting", async () => {
    const sessions = fakeSource([makeSession()]);
    const gate = await buildGate({ sessions });
    expect(gate.session(7n)).toBeDefined();

    sessions.sessions = [];
    await gate.refresh();

    expect(gate.session(7n)).toBeUndefined();
  });
});

describe("serving a verified request", () => {
  it("forwards it to the path that was signed and meters it", async () => {
    const upstream = vi.fn(async (_url: unknown) => jsonResponse({ result: "0x1" }));
    const gate = await buildGate({ fetch: upstream as unknown as typeof globalThis.fetch });
    const request = await signed(makeClient({ now: () => NOW }), "/v1/search?q=bnb", { method: "POST", body: "{}" });

    const result = await gate.handle(request);

    expect(result.charged).toBe(true);
    expect(result.response.status).toBe(200);
    expect(upstream.mock.calls[0]?.[0]).toBe(`${UPSTREAM}/v1/search?q=bnb`);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });

  it("forwards every request to the one address when the upstream is fixed", async () => {
    const upstream = vi.fn(async (_url: unknown) => jsonResponse({ result: "0x1" }));
    const upstreamUrl = "https://rpc.example.com/v2/key";
    const gate = await buildGate({
      upstreamUrl,
      forward: "fixed",
      fetch: upstream as unknown as typeof globalThis.fetch,
    });

    await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc", { method: "POST", body: "{}" }));

    expect(upstream.mock.calls[0]?.[0]).toBe(upstreamUrl);
  });

  it("refuses a route the seller does not sell, before it is forwarded or charged", async () => {
    const upstream = vi.fn(async (_url: unknown) => jsonResponse({ ok: true }));
    const gate = await buildGate({ routes: ["GET /v1/*"], fetch: upstream as unknown as typeof globalThis.fetch });
    const client = makeClient({ now: () => NOW });

    for (const [method, path] of [
      ["GET", "/admin"],
      ["DELETE", "/v1/users/42"],
      ["GET", "/v1/..%2fadmin"],
    ] as const) {
      await expect(gate.handle(await signed(client, path, { method })), path).rejects.toMatchObject({
        code: "route_not_served",
        status: 404,
      });
    }
    expect(upstream.mock.calls.length).toBe(0);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);

    await gate.handle(await signed(client, "/v1/users/42"));
    expect(upstream.mock.calls.length).toBe(1);
  });

  // Checked after the signature, so the answer does not map a seller's API for someone who has not
  // paid for a session.
  it("tells an unsigned caller nothing about which routes exist", async () => {
    const gate = await buildGate({ routes: ["GET /v1/*"] });
    const unsigned = { method: "GET", target: "/admin", headers: new Headers(), body: undefined };

    await expect(gate.handle(unsigned)).rejects.toMatchObject({ code: "unknown_session" });
  });

  it("does not forward the NF-REQ-1 headers, which the upstream has no use for", async () => {
    let forwarded = new Headers();
    const upstream = vi.fn(async (_url: unknown, init?: RequestInit) => {
      forwarded = new Headers(init?.headers);
      return jsonResponse({ ok: true });
    });
    const gate = await buildGate({ fetch: upstream as unknown as typeof globalThis.fetch });
    const request = await signed(makeClient({ now: () => NOW }), "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    request.headers.set("host", "gate.example.com");

    await gate.handle(request);

    for (const name of Object.values(NF_HEADERS)) {
      expect(forwarded.get(name)).toBeNull();
    }
    expect(forwarded.get("host")).toBeNull();
    expect(forwarded.get("content-type")).toBe("application/json");
    expect(forwarded.get("accept-encoding")).toBe("identity");
  });

  it("refuses to follow a redirect, because a redirected POST becomes a bodiless GET", async () => {
    let init: RequestInit | undefined;
    const upstream = vi.fn(async (_url: string, options?: RequestInit) => {
      init = options;
      return jsonResponse({ ok: true });
    });
    const gate = await buildGate({ fetch: upstream as unknown as typeof globalThis.fetch });

    await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc", { method: "POST", body: "{}" }));

    expect(init?.redirect).toBe("error");
  });
});

describe("what is charged", () => {
  it("a 4xx from the upstream is: the request was served", async () => {
    const gate = await buildGate({
      fetch: (async () => jsonResponse({ error: "bad params" }, 400)) as unknown as typeof globalThis.fetch,
    });

    const result = await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));

    expect(result.charged).toBe(true);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });

  // The credential the API turned down is the gate's own. The caller has none, so it can neither
  // cause this nor fix it.
  it("a 401 from the upstream is not", async () => {
    const gate = await buildGate({
      fetch: (async () => jsonResponse({ error: "missing api key" }, 401)) as unknown as typeof globalThis.fetch,
    });

    const result = await gate.handle(await signed(makeClient({ now: () => NOW }), "/v1/users"));

    expect(result.response.status).toBe(401);
    expect(result.charged).toBe(false);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  it("a 5xx is not: that is the seller's fault, not the buyer's", async () => {
    const gate = await buildGate({
      fetch: (async () => jsonResponse({ error: "boom" }, 503)) as unknown as typeof globalThis.fetch,
    });

    const result = await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));

    expect(result.charged).toBe(false);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  it("a request that never reached the upstream is not, and the reservation goes back", async () => {
    const gate = await buildGate({
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof globalThis.fetch,
    });

    await expect(gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"))).rejects.toThrow(/fetch failed/);
    expect(gate.ledger.usageOf(7n).unsettled).toBe(0n);
  });
});

describe("the allowance", () => {
  it("runs out with a 402 once the set-aside is spent", async () => {
    const sessions = fakeSource([makeSession({ setAside: 2n * PRICE, spent: 0n })]);
    const gate = await buildGate({ sessions });
    const client = makeClient({ now: () => NOW });

    await gate.handle(await signed(client, "/rpc?n=1"));
    await gate.handle(await signed(client, "/rpc?n=2"));

    try {
      await gate.handle(await signed(client, "/rpc?n=3"));
      expect.unreachable("the third call should have been refused");
    } catch (error) {
      expect(error).toBeInstanceOf(GateRejection);
      expect((error as GateRejection).code).toBe("allowance_exhausted");
      expect((error as GateRejection).status).toBe(402);
      expect((error as GateRejection).body()).toEqual({ error: "allowance_exhausted" });
    }
  });

  // From an early review: checking the allowance, serving, and only then metering lets
  // concurrent requests all pass the same check. Over Nym that window is seconds wide.
  it("is reserved before dispatch, so parallel calls cannot overrun it", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const upstream = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return jsonResponse({ ok: true });
    });

    const sessions = fakeSource([makeSession({ setAside: 3n * PRICE, spent: 0n })]);
    const gate = await buildGate({ sessions, fetch: upstream as unknown as typeof globalThis.fetch });
    const client = makeClient({ now: () => NOW });

    const requests = await Promise.all(
      Array.from({ length: 10 }, (_unused, index) => signed(client, `/rpc?n=${index}`)),
    );
    const settled = await Promise.allSettled(requests.map((request) => gate.handle(request)));

    const served = settled.filter((entry) => entry.status === "fulfilled").length;
    const refused = settled.filter(
      (entry) => entry.status === "rejected" && entry.reason instanceof GateRejection,
    ).length;

    expect(served).toBe(3);
    expect(refused).toBe(7);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(upstream.mock.calls.length).toBe(3);
  });

  it("counts what the chain already charged, not just what this process served", async () => {
    const sessions = fakeSource([makeSession({ setAside: 10n * PRICE, spent: 9n * PRICE })]);
    const gate = await buildGate({ sessions });
    const client = makeClient({ now: () => NOW });

    await gate.handle(await signed(client, "/rpc?n=1"));
    await expect(gate.handle(await signed(client, "/rpc?n=2"))).rejects.toThrow(GateRejection);
  });
});

describe("the restart state", () => {
  it("carries unsettled usage and the nonce set across a restart", async () => {
    const path = await statePath();
    const sessions = fakeSource([makeSession()]);
    const first = await buildGate({ sessions, statePath: path });
    const client = makeClient({ now: () => NOW });
    const request = await signed(client, "/rpc?n=1");

    await first.handle(request);
    await first.persist();

    const written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(written.unsettled).toEqual({ "7": PRICE.toString(10) });
    expect((written.nonces as unknown[]).length).toBe(1);

    const second = await buildGate({ sessions, statePath: path });
    expect(second.ledger.usageOf(7n).unsettled).toBe(PRICE);
    // The same request again is still a replay, which is the point of persisting the set.
    await expect(second.handle(request)).rejects.toThrow(/replay/);
  });

  // Nonces are in the file on purpose: without them a restart lets a request captured in the last
  // 60 seconds be served and charged again. They are public header values. Nothing else is.
  it("holds no key, no address, no signature and no body", async () => {
    const path = await statePath();
    const gate = await buildGate({ statePath: path });
    const request = await signed(makeClient({ now: () => NOW }), "/rpc", { method: "POST", body: '{"secret":1}' });
    const signature = request.headers.get(NF_HEADERS.sig) ?? "";
    await gate.handle(request);
    await gate.persist();

    const raw = await readFile(path, "utf8");
    expect(raw).not.toContain(signature);
    expect(raw).not.toContain(SESSION_ACCOUNT.address.toLowerCase());
    expect(raw).not.toContain(SESSION_ACCOUNT.address);
    expect(raw).not.toContain("secret");
    // Every hex string in it is a 16-byte nonce, never a 20-byte address or a 32-byte key.
    for (const [, hex] of raw.matchAll(/0x([0-9a-f]+)/g)) {
      expect(hex?.length).toBe(32);
    }
  });

  it("starts clean on a file from another API, which would credit another seller's usage", async () => {
    const path = await statePath();
    const first = await buildGate({ statePath: path, apiId: API_ID });
    await first.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));
    await first.persist();

    const other = await buildGate({
      statePath: path,
      apiId: 4n,
      sessions: fakeSource([makeSession({ apiId: 4n })]),
    });
    expect(other.ledger.usageOf(7n).unsettled).toBe(0n);
  });
});

describe("the snapshot", () => {
  it("reports what each session has left, with no handles and no keys", async () => {
    const sessions = fakeSource([makeSession({ setAside: 5n * PRICE, spent: PRICE })]);
    const gate = await buildGate({ sessions });

    expect(gate.snapshot()).toEqual([
      {
        sessionId: "7",
        pricePerCall: PRICE.toString(10),
        remaining: (4n * PRICE).toString(10),
        callsLeft: "4",
        reported: "0",
        unsettled: "0",
      },
    ]);
  });
});
