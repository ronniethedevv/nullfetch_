import { describe, expect, it } from "vitest";
import { MAX_CLOCK_SKEW_SECONDS, MAX_REQUEST_AGE_SECONDS, NF_HEADERS } from "@nullfetch/client";
import { GateRejection } from "../src/errors.ts";
import { BOOT_GUARD_SECONDS, NonceSet } from "../src/nonces.ts";
import { verifyRequest } from "../src/verify.ts";
import type { SessionRecord } from "../src/sessions.ts";
import { CHAIN_ID, ORIGIN, OTHER_KEY, VAULT, makeClient, makeSession, signed } from "./helpers.ts";

const NOW = 1_700_000_000;

function options(overrides: Partial<Parameters<typeof verifyRequest>[1]> = {}) {
  const session = makeSession();
  return {
    chainId: CHAIN_ID,
    vault: VAULT,
    publicOrigin: ORIGIN,
    lookup: (sessionId: bigint) => (sessionId === session.sessionId ? session : undefined),
    nonces: new NonceSet(NOW - 1_000),
    nowSeconds: NOW,
    ...overrides,
  };
}

async function reject(request: Awaited<ReturnType<typeof signed>>, opts = options()): Promise<GateRejection> {
  try {
    await verifyRequest(request, opts);
  } catch (error) {
    if (error instanceof GateRejection) return error;
    throw error;
  }
  throw new Error("expected a rejection");
}

describe("a well-formed request", () => {
  it("verifies and names its session", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc", { method: "POST", body: "{}" });
    const verified = await verifyRequest(request, options());

    expect(verified.session.sessionId).toBe(7n);
    expect(verified.message.path).toBe("/rpc");
    expect(verified.message.origin).toBe(ORIGIN);
  });

  it("verifies with a query string, in the order it was sent", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc?b=2&a=1");
    const verified = await verifyRequest(request, options());

    expect(verified.message.path).toBe("/rpc?b=2&a=1");
  });
});

// I9: every rejection path has a test, and each answers with the code and status the spec names.
describe("rejections", () => {
  it("unknown session: no such id", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    const rejection = await reject(request, options({ lookup: () => undefined }));

    expect(rejection.code).toBe("unknown_session");
    expect(rejection.status).toBe(403);
  });

  it("unknown session: a header that is not a session id at all", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.set(NF_HEADERS.session, "seven");

    expect((await reject(request)).code).toBe("unknown_session");
  });

  it("unknown session: id zero, which the contract never issues", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.set(NF_HEADERS.session, "0");

    expect((await reject(request)).code).toBe("unknown_session");
  });

  it("unknown session: the header missing entirely", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.delete(NF_HEADERS.session);

    expect((await reject(request)).code).toBe("unknown_session");
  });

  it("session revoked", async () => {
    const revoked: SessionRecord = makeSession({ revokedAt: BigInt(NOW - 10) });
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    const rejection = await reject(request, options({ lookup: () => revoked }));

    expect(rejection.code).toBe("session_revoked");
    expect(rejection.status).toBe(403);
  });

  it("session expired", async () => {
    const expired = makeSession({ expiresAt: BigInt(NOW) });
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    const rejection = await reject(request, options({ lookup: () => expired }));

    expect(rejection.code).toBe("session_expired");
    expect(rejection.status).toBe(403);
  });

  it("session expired: a closed session, which is past its grace window", async () => {
    const closed = makeSession({ closed: true });
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");

    expect((await reject(request, options({ lookup: () => closed }))).code).toBe("session_expired");
  });

  it("stale request: too old", async () => {
    const old = makeClient({ now: () => NOW - MAX_REQUEST_AGE_SECONDS - 1 });
    const rejection = await reject(await signed(old, "/rpc"));

    expect(rejection.code).toBe("stale_request");
    expect(rejection.status).toBe(401);
  });

  it("stale request: dated into the future, which has no legitimate cause", async () => {
    const ahead = makeClient({ now: () => NOW + MAX_CLOCK_SKEW_SECONDS + 1 });

    expect((await reject(await signed(ahead, "/rpc"))).code).toBe("stale_request");
  });

  it("stale request: an unreadable timestamp", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.set(NF_HEADERS.ts, "not-a-time");

    expect((await reject(request)).code).toBe("stale_request");
  });

  it("stale request: a timestamp too large to be one", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.set(NF_HEADERS.ts, (2n ** 64n).toString(10));

    expect((await reject(request)).code).toBe("stale_request");
  });

  it("bad signature: signed by another key", async () => {
    const stranger = makeClient({ now: () => NOW, key: OTHER_KEY });
    const rejection = await reject(await signed(stranger, "/rpc"));

    expect(rejection.code).toBe("bad_signature");
    expect(rejection.status).toBe(401);
  });

  it("bad signature: a body swapped after signing", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc", { method: "POST", body: '{"a":1}' });
    request.body = new TextEncoder().encode('{"a":2}');

    expect((await reject(request)).code).toBe("bad_signature");
  });

  it("bad signature: a content type swapped after signing", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    request.headers.set("content-type", "text/plain");

    expect((await reject(request)).code).toBe("bad_signature");
  });

  it("bad signature: a method swapped after signing", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc", { method: "POST", body: "{}" });
    request.method = "PUT";

    expect((await reject(request)).code).toBe("bad_signature");
  });

  it("bad signature: a malformed signature", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.set(NF_HEADERS.sig, "0xdead");

    expect((await reject(request)).code).toBe("bad_signature");
  });

  it("bad signature: a malformed nonce", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.headers.set(NF_HEADERS.nonce, "0x01");

    expect((await reject(request)).code).toBe("bad_signature");
  });

  it("bad signature: a signature for a different vault", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    const rejection = await reject(request, options({ vault: "0x3333333333333333333333333333333333333333" }));

    expect(rejection.code).toBe("bad_signature");
  });

  it("bad signature: a signature for a different chain", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");

    expect((await reject(request, options({ chainId: 56 }))).code).toBe("bad_signature");
  });

  it("replay: the same nonce twice", async () => {
    const opts = options();
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");

    await verifyRequest(request, opts);
    const rejection = await reject(request, opts);

    expect(rejection.code).toBe("replay");
    expect(rejection.status).toBe(409);
  });
});

describe("the raw target", () => {
  // The gate compares the raw target against its own canonical form instead of normalising first.
  // Normalising first would let two different targets collapse onto one signed path, so the
  // signature would cover a path that was not the one served.
  const mismatches = ["/rpc/../rpc", "//rpc", "/./rpc"];

  for (const target of mismatches) {
    it(`is refused when it does not equal the canonical form: ${target}`, async () => {
      const request = await signed(makeClient({ now: () => NOW }), "/rpc");
      request.target = target;

      expect((await reject(request)).code).toBe("bad_signature");
    });
  }

  it("is refused when it is not a target at all", async () => {
    const request = await signed(makeClient({ now: () => NOW }), "/rpc");
    request.target = "http://elsewhere.example.com/rpc";

    expect((await reject(request)).code).toBe("bad_signature");
  });
});

describe("a signature for one of the seller's other hostnames", () => {
  // Origin is signed because a seller who runs an apex and a www, a staging host, a CDN alias or
  // both halves of a blue/green deploy otherwise has two gates that each accept and each meter the
  // same request, and nonce memory is per process.
  it("does not verify at this one", async () => {
    const client = makeClient({ now: () => NOW });
    const request = await signed(client, "/rpc");
    const rejection = await reject(request, options({ publicOrigin: "https://www.gate.example.com" }));

    expect(rejection.code).toBe("bad_signature");
  });
});

describe("the boot guard", () => {
  // A restart cannot know whether a request from before it started was already served, so for the
  // length of the request window it refuses them rather than risk serving one twice.
  it("refuses a request dated before this process started", async () => {
    const startedAt = NOW - 10;
    const client = makeClient({ now: () => startedAt - 5 });
    const request = await signed(client, "/rpc");

    const rejection = await reject(request, options({ nonces: new NonceSet(startedAt) }));
    expect(rejection.code).toBe("stale_request");
  });

  it("lifts once the request window has passed, because nothing older can still be fresh", async () => {
    const startedAt = NOW - BOOT_GUARD_SECONDS;
    const client = makeClient({ now: () => NOW });
    const request = await signed(client, "/rpc");

    await expect(verifyRequest(request, options({ nonces: new NonceSet(startedAt) }))).resolves.toBeDefined();
  });
});
