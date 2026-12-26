import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CHARGED_HEADER, NF_HEADERS } from "@nullfetch/client";
import { GateRejection, GateStartupError } from "../src/errors.ts";
import { MAX_CHAIN_AGE_SECONDS, createGate } from "../src/gate.ts";
import type { GateOptions } from "../src/gate.ts";
import {
  API_ID,
  CHAIN_ID,
  ORIGIN,
  OTHER_KEY,
  PRICE,
  SESSION_ACCOUNT,
  VAULT,
  fakeSource,
  jsonResponse,
  makeClient,
  makeSession,
  signed,
  TODAY,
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

  // Followed here, a redirected POST would become a GET with no body, and the seller's key would go
  // wherever the API pointed. A fixed address often has a key in it, so there even the answer is kept
  // from the buyer.
  it("never follows a redirect itself", async () => {
    const seen: (string | undefined)[] = [];
    const upstream = (async (_url: string, options?: RequestInit) => {
      seen.push(options?.redirect);
      return jsonResponse({ ok: true });
    }) as unknown as typeof globalThis.fetch;
    const client = makeClient({ now: () => NOW });

    for (const forward of ["path", "fixed"] as const) {
      const gate = await buildGate({ fetch: upstream, forward });
      await gate.handle(await signed(client, "/rpc", { method: "POST", body: "{}" }));
    }

    expect(seen).toEqual(["manual", "error"]);
  });
});

describe("what is charged", () => {
  it("a 4xx is not, unless the seller charges for those", async () => {
    for (const status of [400, 404, 422, 429]) {
      for (const chargeErrors of [undefined, false, true]) {
        const gate = await buildGate({
          fetch: (async () => jsonResponse({ error: "bad params" }, status)) as unknown as typeof globalThis.fetch,
          ...(chargeErrors === undefined ? {} : { chargeErrors }),
        });

        const result = await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));

        const charged = chargeErrors === true;
        expect(result.response.status).toBe(status);
        expect(result.charged, `${status}, chargeErrors ${chargeErrors}`).toBe(charged);
        expect(gate.ledger.usageOf(7n).unsettled).toBe(charged ? PRICE : 0n);
        expect(result.response.headers.get(CHARGED_HEADER)).toBe(charged ? "1" : "0");
      }
    }
  });

  it("a route costs what the list says it does, and says so on the answer", async () => {
    const gate = await buildGate({ routes: ["GET /v1/*", "POST /v1/search x5"] });
    const client = makeClient({ now: () => NOW });

    const cheap = await gate.handle(await signed(client, "/v1/users"));
    const dear = await gate.handle(await signed(client, "/v1/search", { method: "POST", body: "{}" }));

    expect(cheap.response.headers.get(CHARGED_HEADER)).toBe("1");
    expect(dear.response.headers.get(CHARGED_HEADER)).toBe("5");
    expect(gate.ledger.usageOf(7n).unsettled).toBe(6n * PRICE);
  });

  it("a dear call is refused when what is left would only pay for a cheap one", async () => {
    const upstream = vi.fn(async () => jsonResponse({ ok: true }));
    const gate = await buildGate({
      routes: ["GET /v1/*", "POST /v1/search x5"],
      sessions: fakeSource([makeSession({ setAside: 5_999n, spent: 1_000n })]),
      fetch: upstream as unknown as typeof globalThis.fetch,
    });
    const client = makeClient({ now: () => NOW });

    await expect(gate.handle(await signed(client, "/v1/search", { method: "POST" }))).rejects.toMatchObject({
      code: "allowance_exhausted",
    });
    expect(upstream.mock.calls.length).toBe(0);
    await gate.handle(await signed(client, "/v1/users"));
    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });

  // What a settlement carries to the chain, nothing brings back. The settler runs on its own clock,
  // so it can land in the middle of a call that then fails.
  it("a failed call is not, even when a settlement ran while it was waiting", async () => {
    let gate: Awaited<ReturnType<typeof buildGate>> | undefined;
    const settled: bigint[] = [];
    gate = await buildGate({
      fetch: (async () => {
        const total = gate!.ledger.cumulative(7n);
        settled.push(total);
        gate!.ledger.markSettled(7n, total);
        return jsonResponse({ error: "no such user" }, 404);
      }) as unknown as typeof globalThis.fetch,
    });

    const result = await gate.handle(await signed(makeClient({ now: () => NOW }), "/v1/users/9"));

    expect(result.charged).toBe(false);
    expect(settled).toEqual([0n]);
    expect(gate.ledger.cumulative(7n)).toBe(0n);
  });

  // Paid for once, at the address it leads to. A redirect to a file held somewhere else is the end of
  // the road, so that one is what the buyer bought.
  it("a redirect to something else on sale is not, and one that leads away is", async () => {
    const cases: [string, bigint][] = [
      [`${UPSTREAM}/v1/users/7`, 0n],
      ["/v1/users/7", 0n],
      ["/internal/users/7", PRICE],
      ["https://files.example.net/report.pdf", PRICE],
    ];
    for (const [location, owed] of cases) {
      const gate = await buildGate({
        routes: ["GET /v1/*"],
        fetch: (async () => new Response(null, { status: 302, headers: { location } })) as never,
      });

      const result = await gate.handle(await signed(makeClient({ now: () => NOW }), "/v1/me"));

      expect(result.response.status).toBe(302);
      expect(gate.ledger.usageOf(7n).unsettled, location).toBe(owed);
    }
  });

  // Free for any redirect to something on sale, a dear route that answers with one could be used for
  // nothing: read the `Location`, or let the work be done, and never follow it.
  it("a redirect is, in full, when it leads somewhere cheaper or after the work was done", async () => {
    const routes = ["GET /v1/*", "GET /v1/report x5", "GET /v1/full x9", "POST /v1/jobs x5"];
    const cases: [string, string, number, string, bigint][] = [
      ["GET", "/v1/report", 302, "/v1/users/7", 5n],
      ["GET", "/v1/report", 302, "/v1/full", 0n],
      ["GET", "/v1/users", 302, "/v1/report", 0n],
      ["POST", "/v1/jobs", 303, "/v1/full", 5n],
      ["POST", "/v1/jobs", 302, "/v1/full", 5n],
      // Kept as a POST, and there is no POST on sale there.
      ["POST", "/v1/jobs", 307, "/v1/full", 5n],
      ["POST", "/v1/jobs", 307, "/v1/jobs?retry=1", 0n],
    ];
    for (const [method, path, status, location, units] of cases) {
      const gate = await buildGate({
        routes,
        fetch: (async () => new Response(null, { status, headers: { location } })) as never,
      });

      const result = await gate.handle(await signed(makeClient({ now: () => NOW }), path, { method }));

      const name = `${method} ${path} ${status} to ${location}`;
      expect(result.response.headers.get(CHARGED_HEADER), name).toBe(`${units}`);
      expect(gate.ledger.usageOf(7n).unsettled, name).toBe(units * PRICE);
    }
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
    // The one address in it is the vault's own, which says whose session numbers these are.
    const { vault, ...rest } = JSON.parse(raw) as { vault: string };
    expect(vault).toBe(VAULT);
    for (const [, hex] of JSON.stringify(rest).matchAll(/0x([0-9a-fA-F]+)/g)) {
      expect(hex?.length).toBe(32);
    }
  });

  // Stopped with nothing said, as a crash or a host out of memory does it: `persist` is never called.
  it("loses no call whose answer went out, when the process is killed", async () => {
    const path = await statePath();
    const sessions = fakeSource([makeSession()]);
    const killed = await buildGate({ sessions, statePath: path });
    const client = makeClient({ now: () => NOW });
    for (const n of [1, 2, 3]) {
      await killed.handle(await signed(client, `/rpc?n=${n}`));
      // Read in one go, with no time for a write that is still under way.
      expect(readFileSync(path, "utf8").endsWith(`\n7 ${n}000\n`)).toBe(true);
    }

    const next = await buildGate({ sessions, statePath: path });
    expect(next.ledger.usageOf(7n)).toEqual({ reported: 0n, unsettled: 3n * PRICE });
  });

  it("remembers that a charge was given back, too", async () => {
    const path = await statePath();
    const sessions = fakeSource([makeSession()]);
    const half = () =>
      new Response(
        new ReadableStream({
          start: (body) => body.enqueue(new TextEncoder().encode("half")),
          pull: (body) => body.error(new Error("connection lost")),
        }),
      );
    const killed = await buildGate({ sessions, statePath: path, fetch: async () => half() });
    const { response } = await killed.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));
    expect(await readFile(path, "utf8")).toMatch(/\n7 1000\n$/);
    await expect(response.text()).rejects.toThrow();
    await vi.waitFor(async () => expect(await readFile(path, "utf8")).toMatch(/\n7 1000\n7 0\n$/));

    const next = await buildGate({ sessions, statePath: path });
    expect(next.ledger.usageOf(7n).unsettled).toBe(0n);
  });

  // The vault takes totals. Counted from nothing, the next 5 calls would add up to what it has already been paid.
  it("goes on from what the chain has charged when its file is gone", async () => {
    const sessions = fakeSource([makeSession({ spent: 5n * PRICE })]);
    const gate = await buildGate({ sessions });
    await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));

    expect(gate.ledger.usageOf(7n)).toEqual({ reported: 5n * PRICE, unsettled: PRICE });
  });

  it("does the same for a session whose amounts are read later than it is found", async () => {
    const session = makeSession({ spent: undefined });
    const gate = await buildGate({ sessions: fakeSource([session]) });
    session.spent = 5n * PRICE;
    await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));

    expect(gate.ledger.usageOf(7n)).toEqual({ reported: 5n * PRICE, unsettled: PRICE });
  });

  it("does not hold a call against the budget twice when it was settled just before the restart", async () => {
    const path = await statePath();
    const first = await buildGate({ statePath: path });
    const client = makeClient({ now: () => NOW });
    for (const n of [1, 2, 3, 4]) await first.handle(await signed(client, `/rpc?n=${n}`));

    const settled = fakeSource([makeSession({ setAside: 10n * PRICE, spent: 4n * PRICE })]);
    const next = await buildGate({ sessions: settled, statePath: path });
    expect(next.snapshot()[0]?.callsLeft).toBe("6");
  });

  it("does not keep an answer from its buyer because the seller's disk is full", async () => {
    const path = await statePath();
    const gate = await buildGate({ statePath: path });
    await rm(dirname(path), { recursive: true });

    const { response, charged } = await gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));
    expect(charged).toBe(true);
    expect(await response.json()).toEqual({ ok: true });
    expect(gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
  });

  it("does not start when it could write nothing down", async () => {
    const folder = dirname(await statePath());
    await expect(buildGate({ statePath: folder })).rejects.toThrow(/EISDIR|ENOTEMPTY|EEXIST/);
  });

  it("starts clean on a file from another API, which would credit another seller's usage", async () => {
    const path = await statePath();
    const first = await buildGate({ statePath: path, apiId: API_ID });
    await first.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));
    await first.persist();

    const another = { statePath: path, apiId: 4n, sessions: fakeSource([makeSession({ apiId: 4n })]) };
    const other = await buildGate(another);
    expect(other.ledger.usageOf(7n).unsettled).toBe(0n);

    // And what is charged there is that one's, not added to the other's.
    for (const n of [1, 2]) await other.handle(await signed(makeClient({ now: () => NOW }), `/rpc?n=${n}`));
    expect((await buildGate(another)).ledger.usageOf(7n).unsettled).toBe(2n * PRICE);
  });
});

describe("when a session's amounts are not decrypted yet", () => {
  const upstream = () => vi.fn(async (_url: unknown) => jsonResponse({ ok: true }));

  it.each([
    ["either of them", { setAside: undefined, spent: undefined }],
    ["what it may spend", { setAside: undefined }],
    ["what it has spent, which is not nothing", { spent: undefined }],
    ["what it may spend in a day", { dailyLimit: undefined }],
    ["what it may still spend today", { dayCeiling: undefined }],
  ])("serves nothing and says to wait, when it cannot read %s", async (_, unread) => {
    const api = upstream();
    const gate = await buildGate({
      sessions: fakeSource([makeSession(unread)]),
      fetch: api as unknown as typeof globalThis.fetch,
    });

    const refusal = gate.handle(await signed(makeClient({ now: () => NOW }), "/rpc"));

    await expect(refusal).rejects.toMatchObject({ code: "session_not_ready", status: 503 });
    expect(api).not.toHaveBeenCalled();
    expect(gate.ledger.cumulative(7n)).toBe(0n);
  });

  it("serves the next call as soon as they are, without waiting for another read of the chain", async () => {
    const session = makeSession({ setAside: undefined, spent: undefined });
    const gate = await buildGate({ sessions: fakeSource([session]) });
    const client = makeClient({ now: () => NOW });
    await expect(gate.handle(await signed(client, "/rpc"))).rejects.toMatchObject({ code: "session_not_ready" });

    Object.assign(session, { setAside: 10_000n, spent: 0n, dailyLimit: 10_000n, dayCeiling: 10_000n, day: TODAY });

    expect((await gate.handle(await signed(client, "/rpc"))).charged).toBe(true);
  });

  // Only the holder of the key learns this much, and a caller is told first about what waiting will not mend.
  it("says so only to the app itself, and only when nothing else is wrong", async () => {
    const session = makeSession({ setAside: undefined, spent: undefined });
    const gate = await buildGate({ sessions: fakeSource([session]), routes: ["GET /v1/*"] });
    const stranger = makeClient({ now: () => NOW, key: OTHER_KEY });
    const client = makeClient({ now: () => NOW });

    await expect(gate.handle(await signed(stranger, "/v1/a"))).rejects.toMatchObject({ code: "bad_signature" });
    await expect(gate.handle(await signed(client, "/other"))).rejects.toMatchObject({ code: "route_not_served" });
    session.revokedAt = BigInt(NOW - 1);
    await expect(gate.handle(await signed(client, "/v1/a"))).rejects.toMatchObject({ code: "session_revoked" });
  });
});

describe("a daily limit", () => {
  const MIDNIGHT = (TODAY + 1) * 86_400;
  /** Three calls a day, out of a budget of ten. */
  const limited = (overrides = {}) => makeSession({ dailyLimit: 3_000n, dayCeiling: 3_000n, ...overrides });

  async function gateAt(seconds: number, session = limited(), routes?: string[]) {
    const source = fakeSource([session]);
    source.lastBlock = seconds;
    const gate = await buildGate({
      sessions: source,
      now: () => seconds,
      ...(routes === undefined ? {} : { routes }),
    });
    const client = makeClient({ now: () => seconds });
    return { source, gate, call: async (path = "/rpc") => gate.handle(await signed(client, path)) };
  }

  it("stops a session for the day with most of its budget left, and says which of the two it was", async () => {
    const { gate, call } = await gateAt(MIDNIGHT - 100);
    for (let made = 0; made < 3; made += 1) expect((await call()).charged).toBe(true);

    await expect(call()).rejects.toMatchObject({ code: "daily_limit_reached", status: 402 });
    expect(gate.snapshot()[0]).toMatchObject({ remaining: "0", callsLeft: "0", unsettled: "3000" });
  });

  it("goes by the day of the last block, not by its own clock", async () => {
    const { source, call } = await gateAt(MIDNIGHT - 30);
    for (let made = 0; made < 3; made += 1) await call();
    // The clock has not moved here, and the chain has: what the contract will go by is the chain.
    source.lastBlock = MIDNIGHT - 1;
    await expect(call()).rejects.toMatchObject({ code: "daily_limit_reached" });
    source.lastBlock = MIDNIGHT;
    // The three are not settled yet, so they count on the new day. The contract would count them there too.
    await expect(call()).rejects.toMatchObject({ code: "daily_limit_reached" });
  });

  it("allows the whole limit again on a new day, once the day before is settled", async () => {
    const session = limited();
    const { source, gate, call } = await gateAt(MIDNIGHT - 30, session);
    for (let made = 0; made < 3; made += 1) await call();
    gate.ledger.markSettled(7n, 3_000n);
    session.spent = 3_000n;

    source.lastBlock = MIDNIGHT;
    for (let made = 0; made < 3; made += 1) expect((await call()).charged).toBe(true);
    await expect(call()).rejects.toMatchObject({ code: "daily_limit_reached" });
  });

  it("calls it spent when tomorrow would not help either", async () => {
    // The set-aside is down to one call, so a dear one has no day it could go through on.
    const nearlyDone = limited({ spent: 9_000n, dayCeiling: 10_000n });
    const { call } = await gateAt(MIDNIGHT - 100, nearlyDone, ["GET /v1/*", "GET /v1/dear x2"]);
    await expect(call("/v1/dear")).rejects.toMatchObject({ code: "allowance_exhausted" });
    expect((await call("/v1/cheap")).charged).toBe(true);
    await expect(call("/v1/cheap")).rejects.toMatchObject({ code: "allowance_exhausted" });

    // And one that costs more than a whole day's limit never can.
    const { call: other } = await gateAt(MIDNIGHT - 100, limited(), ["GET /v1/*", "GET /v1/dear x4"]);
    await expect(other("/v1/dear")).rejects.toMatchObject({ code: "allowance_exhausted" });
  });

  it("does not hold a session that can spend nothing in a day", async () => {
    const { gate, call } = await gateAt(MIDNIGHT - 100, limited({ dailyLimit: 0n, dayCeiling: 0n }));
    expect(gate.snapshot()).toEqual([]);
    await expect(call()).rejects.toMatchObject({ code: "unknown_session" });
  });
});

// The contract charges for whatever a seller settles in time, whenever the calls were made. So a gate that cannot
// see the chain, and goes on, bills a buyer for calls made after they revoked the app.
describe("when the chain cannot be read", () => {
  async function outage(options: Partial<GateOptions> = {}) {
    const clock = { now: NOW };
    const session = makeSession();
    const source = fakeSource([session]);
    source.lastBlock = NOW;
    let up = true;
    const snapshot = vi.fn(async () => {
      // Later, as an answer over a network comes, so a gate that does not wait for it is found out.
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (!up) throw new Error("connect ECONNREFUSED");
      source.lastBlock = clock.now;
      return source.sessions;
    });
    source.snapshot = snapshot;
    const upstream = vi.fn(async () => jsonResponse({ ok: true }));
    const gate = await buildGate({
      sessions: source,
      now: () => clock.now,
      fetch: upstream as unknown as typeof globalThis.fetch,
      ...options,
    });
    snapshot.mockClear();
    const client = makeClient({ now: () => clock.now });
    return {
      gate,
      session,
      source,
      snapshot,
      upstream,
      sign: () => signed(client, "/rpc"),
      call: async () => gate.handle(await signed(client, "/rpc")),
      cut: () => void (up = false),
      restore: () => void (up = true),
      wait: (seconds: number) => void (clock.now += seconds),
    };
  }

  it("takes no calls once the last block it read is over a minute old, and charges for none", async () => {
    const { gate, call, cut, wait, upstream } = await outage();
    cut();
    wait(MAX_CHAIN_AGE_SECONDS);
    await call();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(gate.chain()).toEqual({ secondsBehind: MAX_CHAIN_AGE_SECONDS, takingCalls: true });

    wait(1);
    const refusal = await call().catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(GateRejection);
    expect(refusal).toMatchObject({ code: "chain_unavailable", status: 503 });
    expect((refusal as GateRejection).body()).toEqual({ error: "chain_unavailable" });
    expect(gate.chain()).toEqual({ secondsBehind: MAX_CHAIN_AGE_SECONDS + 1, takingCalls: false });
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(gate.ledger.cumulative(7n)).toBe(PRICE);
  });

  it("does not go on serving an app that was revoked while it could not see", async () => {
    const { gate, call, cut, restore, wait, session } = await outage();
    cut();
    // On chain, and nothing here knows it.
    const revokedAt = BigInt(NOW + 1);
    wait(10);
    await call();
    for (const later of [51, 540, 6_400]) {
      wait(later);
      await expect(call()).rejects.toMatchObject({ code: "chain_unavailable" });
    }

    session.revokedAt = revokedAt;
    restore();
    await expect(call()).rejects.toMatchObject({ code: "session_revoked" });
    // The one call from before the minute was up is all there is to settle.
    expect(gate.ledger.cumulative(7n)).toBe(PRICE);
  });

  it("goes by the block, so an endpoint stuck on an old one does not pass for a chain that can be read", async () => {
    const { call, wait, source } = await outage();
    source.snapshot = async () => source.sessions;
    wait(MAX_CHAIN_AGE_SECONDS + 1);

    await expect(call()).rejects.toMatchObject({ code: "chain_unavailable" });
  });

  it("says that, and not that it has never heard of a session opened since", async () => {
    const { gate, cut, wait, source } = await outage();
    source.sessions = [];
    await gate.refresh();
    cut();
    wait(MAX_CHAIN_AGE_SECONDS + 1);
    const later = makeClient({ now: () => NOW + MAX_CHAIN_AGE_SECONDS + 1 });

    await expect(gate.handle(await signed(later, "/rpc"))).rejects.toMatchObject({ code: "chain_unavailable" });
  });

  it("tries once more first, for a process that has only been asleep", async () => {
    const { gate, call, wait, snapshot, upstream } = await outage();
    wait(3_600);
    await Promise.all([call(), call(), call()]);

    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledTimes(3);
    expect(gate.chain()).toEqual({ secondsBehind: 0, takingCalls: true });
    // Nothing has to be read again for the next one.
    await call();
    expect(snapshot).toHaveBeenCalledTimes(1);
  });

  it("learns of a revoke from that try, when it was asleep through one", async () => {
    const { call, wait, session } = await outage();
    wait(3_600);
    session.revokedAt = BigInt(NOW + 5);

    await expect(call()).rejects.toMatchObject({ code: "session_revoked" });
  });

  it("does not keep a caller waiting on an endpoint that never answers", async () => {
    const { sign, gate, wait, source } = await outage();
    source.snapshot = () => new Promise(() => {});
    wait(MAX_CHAIN_AGE_SECONDS + 1);
    const request = await sign();
    vi.useFakeTimers();
    try {
      const refused = expect(gate.handle(request)).rejects.toMatchObject({ code: "chain_unavailable" });
      await vi.advanceTimersByTimeAsync(5_000);
      await refused;
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the request good to send again", async () => {
    const { sign, gate, cut, restore, wait } = await outage();
    cut();
    wait(MAX_CHAIN_AGE_SECONDS + 1);
    const request = await sign();
    await expect(gate.handle(request)).rejects.toMatchObject({ code: "chain_unavailable" });
    restore();
    wait(5);

    expect((await gate.handle(request)).charged).toBe(true);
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
        reported: PRICE.toString(10),
        unsettled: "0",
      },
    ]);
  });
});
