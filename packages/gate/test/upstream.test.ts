import { describe, expect, it } from "vitest";
import { GateStartupError } from "../src/errors.ts";
import { createUpstream } from "../src/upstream.ts";
import type { UpstreamOptions } from "../src/upstream.ts";
import { makeSession } from "./helpers.ts";

const ORIGIN = "https://gate.example.com";

function upstream(overrides: Partial<UpstreamOptions> = {}) {
  return createUpstream({ upstreamUrl: "http://127.0.0.1:3000", publicOrigin: ORIGIN, forward: "path", ...overrides });
}

function sent(headers: Record<string, string>, overrides: Partial<UpstreamOptions> = {}): Headers {
  const incoming = { method: "GET", target: "/v1/users", headers: new Headers(headers), body: undefined };
  return new Headers(upstream(overrides).request(incoming, makeSession()).headers);
}

describe("where a request goes", () => {
  it("keeps the path and the query", () => {
    expect(upstream().address("/v1/search?q=bnb&page=2")).toBe("http://127.0.0.1:3000/v1/search?q=bnb&page=2");
  });

  it("adds them after the base path, with one slash between", () => {
    for (const upstreamUrl of ["http://127.0.0.1:3000/api", "http://127.0.0.1:3000/api/"]) {
      expect(upstream({ upstreamUrl }).address("/v1/users")).toBe("http://127.0.0.1:3000/api/v1/users");
    }
  });

  // Resolved as a URL reference, `//evil.example/x` is a host, and the seller's key would go to it.
  it("never lets a path choose the host", () => {
    for (const path of [
      "//evil.example/x",
      "///evil.example",
      "/\\evil.example",
      "/@evil.example/",
      "/.evil.example",
    ]) {
      expect(new URL(upstream().address(path)).host, path).toBe("127.0.0.1:3000");
    }
  });

  it("sends every request to one address when it is fixed", () => {
    const upstreamUrl = "https://rpc.example.com/v2/key?tier=1";
    expect(upstream({ upstreamUrl, forward: "fixed" }).address("/rpc?n=1")).toBe(upstreamUrl);
  });
});

describe("what the API receives", () => {
  it("gets the seller's own key, over anything the caller sent under that name", () => {
    const headers = sent({ "x-api-key": "the caller's guess" }, { headers: { "X-Api-Key": "seller-key" } });
    expect(headers.get("x-api-key")).toBe("seller-key");
  });

  // An API trusts these because its own proxy writes them. Passed through, any buyer could claim to
  // be calling from inside the network.
  it("is told no caller address or name, whatever the caller or the host wrote", () => {
    const headers = sent({
      "x-forwarded-for": "127.0.0.1",
      "x-real-ip": "10.0.0.1",
      "cf-connecting-ip": "203.0.113.9",
      forwarded: "for=127.0.0.1",
      "x-forwarded-port": "22",
      x_forwarded_for: "127.0.0.1",
      X_Real_IP: "10.0.0.1",
      "x.forwarded.for": "127.0.0.1",
      "true-client-ip": "10.0.0.1",
      "x-azure-clientip": "10.0.0.1",
      "x-remote-addr": "10.0.0.1",
      "x-vercel-forwarded-for": "10.0.0.1",
      "x-envoy-external-address": "10.0.0.1",
      "cloudfront-viewer-address": "10.0.0.1:443",
      via: "1.1 10.0.0.1",
      "x-remote-user": "admin",
    });
    expect([...headers.keys()].sort()).toEqual(["accept-encoding", "x-forwarded-host", "x-forwarded-proto"]);
  });

  it("is told the public address from the gate's settings, not from the caller", () => {
    const headers = sent({ "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" });
    expect(headers.get("x-forwarded-host")).toBe("gate.example.com");
    expect(headers.get("x-forwarded-proto")).toBe("https");
  });

  it("tells a fixed upstream nothing about the gate, since that is often someone else's service", () => {
    expect([...sent({ accept: "*/*" }, { forward: "fixed" }).keys()].sort()).toEqual(["accept", "accept-encoding"]);
  });

  it("gets no header that would have it serve another path or method than the signed one", () => {
    // PHP reads a dot as an underscore and an underscore as a dash, so all three are one name there.
    for (const name of [
      "x-original-url",
      "x-original-uri",
      "x-rewrite-url",
      "x-envoy-original-path",
      "x-host",
      "x-http-method-override",
      "x-http-method",
      "x-method-override",
      "x_http_method_override",
      "x.http.method.override",
      "x-http.method_override",
    ]) {
      const kept = [...sent({ [name]: "DELETE" }).keys()].filter((key) => !/^(accept-encoding|x-forwarded-)/.test(key));
      expect(kept, name).toEqual([]);
    }
  });

  // To a server that turns names into variables, `x_api_key` and `x-api-key` are one header, and one
  // the caller added arrives joined to the seller's.
  it("gets nothing of the caller's under a name that reads as one of the seller's own", () => {
    const own = sent({ "api-key": "guess", "x-trace-id": "7" }, { headers: { api_key: "seller-key" } });
    expect(own.get("api-key")).toBeNull();
    expect(own.get("api_key")).toBe("seller-key");
    expect(own.get("x-trace-id")).toBe("7");
  });

  it("keeps the caller's ordinary headers", () => {
    const headers = sent({
      accept: "text/csv",
      "if-none-match": '"abc"',
      "x-request-id": "7",
      "x-wallet-address": "0x1",
    });
    expect(headers.get("x-wallet-address")).toBe("0x1");
    expect(headers.get("accept")).toBe("text/csv");
    expect(headers.get("if-none-match")).toBe('"abc"');
    expect(headers.get("x-request-id")).toBe("7");
  });
});

describe("who the API is told is calling", () => {
  const claims = { "x-nf-buyer": "0xdead", x_nf_buyer: "0xdead", "X-NF-Session": "1", x_nf_session: "1" };

  it("is nobody, unless the seller asks", () => {
    expect([...sent(claims).keys()].filter((name) => /nf/.test(name))).toEqual([]);
  });

  it("is the session and the buyer the signature was checked against, not what the caller wrote", () => {
    const headers = sent(claims, { identifyBuyer: true });
    expect(headers.get("x-nf-session")).toBe("7");
    expect(headers.get("x-nf-buyer")).toBe("0x2222222222222222222222222222222222222222");
    expect([...headers.keys()].filter((name) => /nf/.test(name))).toEqual(["x-nf-buyer", "x-nf-session"]);
  });
});

describe("what the buyer receives", () => {
  const asked = (method = "GET") => ({ method, target: "/v1/a", headers: new Headers(), body: undefined });
  const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } });

  it("is a redirect that leads back through the gate, and where it leads", () => {
    const { answer, leadsTo } = upstream().answer(redirect(302, "http://127.0.0.1:3000/v1/b?x=1"), asked(), "/v1/a");
    expect(answer.status).toBe(302);
    expect(answer.headers.get("location")).toBe(`${ORIGIN}/v1/b?x=1`);
    expect(leadsTo).toBe("/v1/b?x=1");
  });

  it("is a redirect to somewhere else, untouched", () => {
    const file = "https://files.example.net/report.pdf?signature=abc";
    const { answer, leadsTo } = upstream().answer(redirect(302, file), asked(), "/v1/a");
    expect(answer.headers.get("location")).toBe(file);
    expect(leadsTo).toBeUndefined();
  });

  // Turned into the gate's address, each of these is the address the buyer just paid to ask for.
  it("is not a redirect that would go round in circles", () => {
    const http = { upstreamUrl: "http://api.example.com" };
    expect(() => upstream(http).answer(redirect(301, "https://api.example.com/v1/a"), asked(), "/v1/a")).toThrow();
    expect(() => upstream(http).answer(redirect(308, "/v1/a"), asked("POST"), "/v1/a")).toThrow();
    // A form that sends the browser back to the same page as a GET is not one of them.
    expect(() => upstream(http).answer(redirect(303, "/v1/a"), asked("POST"), "/v1/a")).not.toThrow();
  });

  it("is not a loop either when the API writes the gate's own address, or has a base path", () => {
    expect(() => upstream().answer(redirect(302, `${ORIGIN}/v1/a`), asked(), "/v1/a")).toThrow(/already at/);
    const based = { upstreamUrl: "http://127.0.0.1:3000/api" };
    for (const location of ["http://127.0.0.1:3000/api/v1/a", "/api/v1/a", `${ORIGIN}/api/v1/a`]) {
      expect(() => upstream(based).answer(redirect(302, location), asked(), "/v1/a"), location).toThrow(/already at/);
    }
  });

  // An API that is told the public host builds its redirects from it, base path and all. Left as
  // they were, the first of these led to a path the gate does not have.
  it("is a redirect the gate can serve when the API has a base path", () => {
    const based = { upstreamUrl: "http://127.0.0.1:3000/api" };
    for (const location of ["http://127.0.0.1:3000/api/v1/b", "/api/v1/b", `${ORIGIN}/api/v1/b`, `${ORIGIN}/v1/b`]) {
      const { answer, leadsTo } = upstream(based).answer(redirect(302, location), asked(), "/v1/a");
      expect(leadsTo, location).toBe("/v1/b");
      expect(new URL(answer.headers.get("location") ?? "", `${ORIGIN}/v1/a`).href, location).toBe(`${ORIGIN}/v1/b`);
    }
  });

  it("is not a second trip for work that was already done", () => {
    for (const status of [301, 302, 303]) {
      expect(upstream().answer(redirect(status, "/v1/b"), asked("POST"), "/v1/a").leadsTo, `${status}`).toBeUndefined();
    }
    for (const status of [307, 308]) {
      expect(upstream().answer(redirect(status, "/v1/b"), asked("POST"), "/v1/a").leadsTo, `${status}`).toBe("/v1/b");
    }
  });

  // `fetch` at the buyer's end answers a 421 by sending the same signed request again, unasked.
  it("is never a 421", () => {
    expect(() => upstream().answer(new Response("", { status: 421 }), asked(), "/v1/a")).toThrow(/421/);
  });

  it("never carries a header that only the gate may set", () => {
    const { answer } = upstream().answer(new Response("x", { headers: { "x-nf-charged": "0" } }), asked(), "/v1/a");
    expect(answer.headers.get("x-nf-charged")).toBeNull();
  });
});

describe("settings that cannot work", () => {
  it("refuses an address it could not use", () => {
    const bad: [Partial<UpstreamOptions>, RegExp][] = [
      [{ upstreamUrl: "not a url" }, /not a URL/],
      [{ upstreamUrl: "ftp://api.example.com" }, /http or https/],
      [{ upstreamUrl: "http://user:pass@127.0.0.1:3000" }, /username or password/],
      [{ upstreamUrl: "http://127.0.0.1:3000/?key=1" }, /base address only/],
      [{ upstreamUrl: ORIGIN }, /call itself/],
    ];
    for (const [options, message] of bad) {
      expect(() => upstream(options), String(options.upstreamUrl)).toThrow(GateStartupError);
      expect(() => upstream(options), String(options.upstreamUrl)).toThrow(message);
    }
  });

  it("refuses to override a header the gate manages", () => {
    for (const name of ["Host", "content-length", "x-nf-sig", "X-NF-Buyer", "connection"]) {
      expect(() => upstream({ headers: { [name]: "x" } }), name).toThrow(/manages that header/);
    }
  });

  // These errors end up in a log, and both of these settings can hold a credential.
  it("quotes neither the address nor a header value in an error", () => {
    const secret = "sk-very-secret";
    for (const options of [
      { upstreamUrl: `ftp://rpc.example.com/${secret}` },
      { upstreamUrl: `http://user:${secret}@rpc.example.com` },
      { headers: { "x-api-key": `${secret}\nx-evil: 1` } },
    ]) {
      try {
        upstream(options);
        expect.unreachable("that should not have started");
      } catch (error) {
        expect(error).toBeInstanceOf(GateStartupError);
        expect((error as Error).message).not.toContain(secret);
      }
    }
  });
});
