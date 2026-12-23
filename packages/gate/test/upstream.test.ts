import { describe, expect, it } from "vitest";
import { GateStartupError } from "../src/errors.ts";
import { createUpstream } from "../src/upstream.ts";
import type { UpstreamOptions } from "../src/upstream.ts";

const ORIGIN = "https://gate.example.com";

function upstream(overrides: Partial<UpstreamOptions> = {}) {
  return createUpstream({ upstreamUrl: "http://127.0.0.1:3000", publicOrigin: ORIGIN, forward: "path", ...overrides });
}

function sent(headers: Record<string, string>, overrides: Partial<UpstreamOptions> = {}): Headers {
  const init = upstream(overrides).request({
    method: "GET",
    target: "/v1/users",
    headers: new Headers(headers),
    body: undefined,
  });
  return new Headers(init.headers);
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
  it("is told no caller address, whatever the caller or the host wrote", () => {
    const headers = sent({
      "x-forwarded-for": "127.0.0.1",
      "x-real-ip": "10.0.0.1",
      "cf-connecting-ip": "203.0.113.9",
      forwarded: "for=127.0.0.1",
      "x-forwarded-port": "22",
      x_forwarded_for: "127.0.0.1",
      X_Real_IP: "10.0.0.1",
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
    const headers = sent({ "x-original-url": "/admin", "x-rewrite-url": "/admin", "x-http-method-override": "DELETE" });
    for (const name of ["x-original-url", "x-rewrite-url", "x-http-method-override"]) {
      expect(headers.get(name), name).toBeNull();
    }
  });

  it("keeps the caller's ordinary headers", () => {
    const headers = sent({ accept: "text/csv", "if-none-match": '"abc"', "x-request-id": "7" });
    expect(headers.get("accept")).toBe("text/csv");
    expect(headers.get("if-none-match")).toBe('"abc"');
    expect(headers.get("x-request-id")).toBe("7");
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
    for (const name of ["Host", "content-length", "x-nf-sig", "connection"]) {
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
