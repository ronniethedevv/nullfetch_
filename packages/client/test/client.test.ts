import { describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import {
  NF_HEADERS,
  NullFetchClientError,
  createNullFetchClient,
  isGateErrorCode,
  parseSessionId,
  parseSessionString,
  recoverRequestSigner,
  unitsCharged,
} from "../src/index.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const ORIGIN = "https://api.example.com";
const ACCOUNT = privateKeyToAccount(KEY);
const VAULT = "0x1111111111111111111111111111111111111111" as const;
const NONCE = "0x0102030405060708090a0b0c0d0e0f10" as Hex;

interface Seen {
  url: string;
  init: RequestInit;
}

function recordingFetch(response: () => Response | Promise<Response> = () => new Response("{}")) {
  const seen: Seen[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return response();
  });
  return { seen, impl: impl as unknown as typeof globalThis.fetch, calls: () => impl.mock.calls.length };
}

function client(overrides: Partial<Parameters<typeof createNullFetchClient>[0]> = {}) {
  return createNullFetchClient({
    session: `7:${KEY}`,
    origin: "https://api.example.com",
    chainId: 97,
    vault: VAULT,
    now: () => 1_700_000_000,
    nonce: () => NONCE,
    ...overrides,
  });
}

describe("session strings", () => {
  it("parse into an id and the key's address", () => {
    const parsed = parseSessionString(`7:${KEY}`);
    expect(parsed.sessionId).toBe(7n);
    expect(parsed.address).toBe(ACCOUNT.address);
  });

  it("tolerate surrounding whitespace, which an env var often carries", () => {
    expect(parseSessionString(` 7:${KEY}\n`).sessionId).toBe(7n);
  });

  const bad: ReadonlyArray<[string, string, RegExp]> = [
    ["no colon", `7${KEY}`, /no colon/],
    ["a non-numeric id", `seven:${KEY}`, /decimal digits/],
    ["session id zero", `0:${KEY}`, /start at 1/],
    ["a short key", "7:0x1234", /64 hex characters/],
    ["a key without 0x", `7:${KEY.slice(2)}`, /64 hex characters/],
  ];

  for (const [name, value, message] of bad) {
    it(`reject ${name}`, () => {
      expect(() => parseSessionString(value)).toThrow(message);
    });
  }

  // A parse failure is the likeliest moment for a session string to reach a log, so no error may
  // carry any part of the key.
  it("never put the key in an error message", () => {
    for (const value of [`7:${KEY}x`, `7:${KEY.slice(0, 40)}`, `x:${KEY}`]) {
      try {
        parseSessionString(value);
        expect.unreachable("should have thrown");
      } catch (error) {
        const text = `${(error as Error).message}${(error as Error).stack ?? ""}`;
        expect(text).not.toContain(KEY.slice(2, 20));
      }
    }
  });

  it("carry a stable code", () => {
    try {
      parseSessionString("nope");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(NullFetchClientError);
      expect((error as NullFetchClientError).code).toBe("bad_session_string");
    }
  });

  it("reject a session id that does not fit in uint256", () => {
    expect(() => parseSessionId((2n ** 256n).toString(10))).toThrow(/uint256/);
  });
});

describe("the two key modes", () => {
  it("accept a session string", () => {
    expect(client().sessionId).toBe(7n);
    expect(client().address).toBe(ACCOUNT.address);
  });

  it("accept the app's own signer and a pasted session id", async () => {
    const own = createNullFetchClient({
      sessionId: "9",
      signer: ACCOUNT,
      origin: "https://api.example.com",
      chainId: 97,
      vault: VAULT,
      now: () => 1_700_000_000,
      nonce: () => NONCE,
    });

    const signed = await own.sign("https://api.example.com/x");
    expect(signed.message.sessionId).toBe(9n);
    expect(
      await recoverRequestSigner({
        chainId: 97,
        vault: VAULT,
        message: signed.message,
        signature: signed.signature,
      }),
    ).toBe(ACCOUNT.address);
  });

  it("refuse both at once, which would leave it ambiguous which key signs", () => {
    expect(() =>
      createNullFetchClient({
        session: `7:${KEY}`,
        sessionId: 9n,
        signer: ACCOUNT,
        origin: ORIGIN,
        chainId: 97,
        vault: VAULT,
      }),
    ).toThrow(/not both/);
  });

  it("refuse neither", () => {
    expect(() => createNullFetchClient({ origin: ORIGIN, chainId: 97, vault: VAULT })).toThrow(/session string/);
  });

  it("refuse a signer that cannot sign typed data", () => {
    expect(() =>
      createNullFetchClient({ sessionId: 9n, signer: {} as never, origin: ORIGIN, chainId: 97, vault: VAULT }),
    ).toThrow(/signTypedData/);
  });

  it("refuse session id zero from the own-key mode too", () => {
    expect(() =>
      createNullFetchClient({ sessionId: 0n, signer: ACCOUNT, origin: ORIGIN, chainId: 97, vault: VAULT }),
    ).toThrow(/start at 1/);
  });
});

describe("what reaches the network", () => {
  it("is only method, headers, body and redirect", async () => {
    const fetchImpl = recordingFetch();
    await client({ fetch: fetchImpl.impl }).fetch("https://api.example.com/v1/call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    const [call] = fetchImpl.seen;
    expect(call?.url).toBe("https://api.example.com/v1/call");
    expect(Object.keys(call?.init ?? {}).sort()).toEqual(["body", "headers", "method", "redirect"]);
    expect(call?.init.redirect).toBe("manual");
    expect(call?.init.method).toBe("POST");
  });

  it("omits the body entirely when there is none", async () => {
    const fetchImpl = recordingFetch();
    await client({ fetch: fetchImpl.impl }).fetch("https://api.example.com/v1/call");

    expect(Object.keys(fetchImpl.seen[0]?.init ?? {}).sort()).toEqual(["headers", "method", "redirect"]);
  });

  it("carries the signature the gate will check", async () => {
    const fetchImpl = recordingFetch();
    const nf = client({ fetch: fetchImpl.impl });
    await nf.fetch("https://api.example.com/v1/call", { method: "POST", body: "{}" });

    const headers = fetchImpl.seen[0]?.init.headers as Record<string, string>;
    const signed = await nf.sign("https://api.example.com/v1/call", { method: "POST", body: "{}" });
    expect(headers[NF_HEADERS.sig]).toBe(signed.signature);
    expect(headers[NF_HEADERS.session]).toBe("7");
  });

  it("passes the caller's abort signal through", async () => {
    const fetchImpl = recordingFetch();
    const controller = new AbortController();
    await client({ fetch: fetchImpl.impl }).fetch("https://api.example.com/x", { signal: controller.signal });

    expect(fetchImpl.seen[0]?.init.signal).toBe(controller.signal);
  });
});

describe("the one seller a client signs for", () => {
  // A session cannot be spent at another host, but its number leads on chain to the buyer's address,
  // and an answer can hold a link to anywhere.
  it("is the only one: a request to any other is neither signed nor sent", async () => {
    const fetchImpl = recordingFetch();
    const nf = client({ fetch: fetchImpl.impl });

    for (const url of [
      "https://evil.example/v1/call",
      "https://api.example.com.evil.example/v1/call",
      "https://api.example.com:8443/v1/call",
      "http://localhost/v1/call",
      "//evil.example/v1/call",
      "/\\evil.example/v1/call",
    ]) {
      await expect(nf.fetch(url), url).rejects.toMatchObject({ code: "wrong_origin" });
      await expect(nf.sign(url), url).rejects.toMatchObject({ code: "wrong_origin" });
    }
    expect(fetchImpl.calls()).toBe(0);
  });

  it("can be asked by path alone", async () => {
    const fetchImpl = recordingFetch();
    const nf = client({ fetch: fetchImpl.impl });

    await nf.fetch("/v1/search?q=bnb");

    expect(fetchImpl.seen[0]?.url).toBe("https://api.example.com/v1/search?q=bnb");
    expect((await nf.sign("/v1/search?q=bnb")).message.origin).toBe(ORIGIN);
    expect(nf.origin).toBe(ORIGIN);
  });

  it("is given as a bare address, which a listing may write with a slash on the end", () => {
    expect(client({ origin: "https://API.example.com:443/" }).origin).toBe(ORIGIN);
    for (const origin of [
      "https://api.example.com/v1",
      "https://api.example.com/?a=1",
      "https://user:pass@api.example.com",
      "api.example.com",
      "",
    ]) {
      expect(() => client({ origin }), origin).toThrow(/address with no path/);
    }
    expect(() => client({ origin: "http://api.example.com" })).toThrow();
  });

  it("may point somewhere else, and that is the caller's to decide on", async () => {
    const location = "https://files.example.net/report.pdf";
    const fetchImpl = recordingFetch(() => new Response(null, { status: 302, headers: { location } }));

    const response = await client({ fetch: fetchImpl.impl }).fetch("/v1/report");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(location);
    expect(fetchImpl.calls()).toBe(1);
  });
});

describe("retries", () => {
  // A timeout or an abort does not cancel a request already in the mixnet, so the gate may have
  // served and metered it. Anything the client retried by itself would charge the buyer twice.
  it("never happen on a server error", async () => {
    const fetchImpl = recordingFetch(() => new Response("boom", { status: 502 }));
    const response = await client({ fetch: fetchImpl.impl }).fetch("https://api.example.com/x");

    expect(response.status).toBe(502);
    expect(fetchImpl.calls()).toBe(1);
  });

  it("never happen on a 402 either", async () => {
    const body = JSON.stringify({ error: "allowance_exhausted" });
    const fetchImpl = recordingFetch(() => new Response(body, { status: 402 }));
    const response = await client({ fetch: fetchImpl.impl }).fetch("https://api.example.com/x");

    expect(response.status).toBe(402);
    expect(isGateErrorCode(((await response.json()) as { error: string }).error)).toBe(true);
    expect(fetchImpl.calls()).toBe(1);
  });

  it("never happen on a transport failure: the error reaches the caller", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const nf = client({ fetch: fetchImpl as unknown as typeof globalThis.fetch });

    await expect(nf.fetch("https://api.example.com/x")).rejects.toThrow(/fetch failed/);
    expect(fetchImpl.mock.calls.length).toBe(1);
  });
});

describe("routed mode", () => {
  it("requires https on port 443, which is what Nym's exit policy accepts", async () => {
    const routed = (origin: string) => client({ routed: true, origin, fetch: recordingFetch().impl });

    await expect(routed("http://localhost:3000").fetch("/x")).rejects.toThrow(/must be https/);
    await expect(routed("https://api.example.com:8443").fetch("/x")).rejects.toThrow(/port 443/);
    await expect(routed(ORIGIN).fetch("https://api.example.com:443/x")).resolves.toBeInstanceOf(Response);
  });

  it("times out by default, and a timeout is not a retry", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response("{}");
    });
    const nf = client({ routed: true, fetch: fetchImpl as unknown as typeof globalThis.fetch });

    await nf.fetch("https://api.example.com/x");
    expect(fetchImpl.mock.calls.length).toBe(1);
  });
});

describe("local development", () => {
  it("signs a loopback gate over plain http", async () => {
    const fetchImpl = recordingFetch();
    const nf = client({ fetch: fetchImpl.impl, origin: "http://127.0.0.1:8787" });
    const signed = await nf.sign("http://127.0.0.1:8787/rpc", { method: "POST" });

    expect(signed.message.origin).toBe("http://127.0.0.1:8787");
  });
});

describe("what a call cost", () => {
  const answer = (charged?: string, status = 200): Response =>
    new Response("{}", { status, headers: charged === undefined ? {} : { "x-nf-charged": charged } });

  it("is what the seller's answer says, whatever its status", () => {
    expect(unitsCharged(answer("5"), "/v1/a")).toBe(5);
    expect(unitsCharged(answer("0", 404), "/v1/a")).toBe(0);
    expect(unitsCharged(answer("1", 302), "/v1/a")).toBe(1);
  });

  it("is nothing for the gate's own pages", () => {
    for (const path of ["/nf/info", "/nf/healthz", "/nf/whoami"]) {
      expect(unitsCharged(answer(), path)).toBe(0);
      expect(unitsCharged(answer(undefined, 503), path)).toBe(0);
    }
  });

  // Not the same as free. It may be a seller that would rather not say.
  it("is not known when nothing says it", () => {
    for (const silent of [answer(), answer(undefined, 504), answer(""), answer("1.5"), answer("-1"), answer("lots")]) {
      expect(unitsCharged(silent, "/v1/a")).toBeUndefined();
    }
    expect(unitsCharged(answer(), "/nf/other")).toBeUndefined();
    expect(unitsCharged(answer("1".repeat(10)), "/v1/a")).toBeUndefined();
  });
});

describe("a clock that is wrong", () => {
  const SELLERS_TIME = 1_700_000_000;
  /** A gate as far as time goes: it refuses what a real one refuses, and says what its own clock reads. */
  function gate(answer: () => Response = () => new Response("{}", { headers: { "x-nf-charged": "1" } })) {
    const stamps: number[] = [];
    const nonces: unknown[] = [];
    const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const ts = Number(headers.get(NF_HEADERS.ts));
      stamps.push(ts - SELLERS_TIME);
      nonces.push(headers.get(NF_HEADERS.nonce));
      return ts > SELLERS_TIME + 5 || SELLERS_TIME - ts > 60 ? refusal() : answer();
    }) as typeof globalThis.fetch;
    return { impl, stamps, nonces };
  }
  const refusal = (headers: Record<string, string> = { date: new Date(SELLERS_TIME * 1000).toUTCString() }) =>
    new Response('{"error":"stale_request"}', { status: 401, headers });
  const paying = (off: number, fetch: typeof globalThis.fetch) =>
    createNullFetchClient({
      session: `7:${KEY}`,
      origin: ORIGIN,
      chainId: 97,
      vault: VAULT,
      fetch,
      now: () => SELLERS_TIME + off,
    });

  for (const [name, off] of [
    ["8 seconds fast", 8],
    ["70 seconds slow", -70],
    ["in the wrong time zone", 7 * 3600],
  ] as const) {
    it(`is put right by the seller's own, when it is ${name}`, async () => {
      const { impl, stamps, nonces } = gate();
      const client = paying(off, impl);
      expect((await client.fetch("/v1")).status).toBe(200);
      expect(stamps).toEqual([off, 0]);
      expect(nonces[0]).not.toBe(nonces[1]);
      // The next one starts out right.
      expect((await client.fetch("/v1")).status).toBe(200);
      expect(stamps).toEqual([off, 0, 0]);
    });
  }

  it("sends the same body again, under a signature of its own", async () => {
    const seen: RequestInit[] = [];
    const { impl } = gate();
    const client = paying(30, (async (url: string, init?: RequestInit) => {
      seen.push(init ?? {});
      return impl(url, init);
    }) as typeof globalThis.fetch);
    await client.fetch("/v1", { method: "POST", body: '{"q":"cats"}' });
    expect(seen.map(({ body }) => body)).toEqual(['{"q":"cats"}', '{"q":"cats"}']);
    const signatures = seen.map(({ headers }) => new Headers(headers).get(NF_HEADERS.sig));
    expect(signatures[0]).not.toBe(signatures[1]);
  });

  it("asks no more than twice, whatever the seller says", async () => {
    let calls = 0;
    const answer = await paying(0, (async () => {
      calls += 1;
      return refusal({ date: new Date((SELLERS_TIME + calls * 100) * 1000).toUTCString() });
    }) as unknown as typeof globalThis.fetch).fetch("/v1");
    expect(calls).toBe(2);
    expect(await answer.json()).toEqual({ error: "stale_request" });
  });

  const leftAlone: [string, () => Response][] = [
    ["does not say the time", () => refusal({})],
    ["gives a time that is none", () => refusal({ date: "yesterday" })],
    ["is more than a day away", () => refusal({ date: new Date((SELLERS_TIME + 90_000) * 1000).toUTCString() })],
    ["agrees about the time", () => refusal()],
    [
      "passed on an answer of the API behind it",
      () => refusal({ date: new Date((SELLERS_TIME + 100) * 1000).toUTCString(), "x-nf-charged": "0" }),
    ],
    [
      "refused for another reason",
      () =>
        new Response('{"error":"bad_signature"}', {
          status: 401,
          headers: { date: new Date((SELLERS_TIME + 100) * 1000).toUTCString() },
        }),
    ],
  ];
  for (const [name, answer] of leftAlone) {
    it(`sends nothing twice when the seller ${name}`, async () => {
      const { impl, calls } = recordingFetch(answer);
      const response = await paying(0, impl).fetch("/v1");
      expect(calls()).toBe(1);
      expect(response.status).toBe(401);
      // Still there to be read.
      expect(await response.json()).toHaveProperty("error");
    });
  }

  it("never repeats a call that was answered, or one that got no answer", async () => {
    const late = { date: new Date((SELLERS_TIME + 100) * 1000).toUTCString() };
    for (const status of [200, 402, 409, 503]) {
      const { impl, calls } = recordingFetch(
        () => new Response('{"error":"stale_request"}', { status, headers: late }),
      );
      await paying(0, impl).fetch("/v1");
      expect(calls()).toBe(1);
    }
    let tries = 0;
    const silent = (async () => {
      tries += 1;
      throw new Error("no answer");
    }) as unknown as typeof globalThis.fetch;
    await expect(paying(0, silent).fetch("/v1")).rejects.toThrow("no answer");
    expect(tries).toBe(1);
  });
});
