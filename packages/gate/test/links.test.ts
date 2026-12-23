import { describe, expect, it } from "vitest";
import { createLinkRewriter, hasRewritableBody } from "../src/links.ts";
import type { LinkRewriterOptions } from "../src/links.ts";

const GATE = "https://gate.example.com";
const API = "https://api.example.com";

function rewriter(overrides: Partial<LinkRewriterOptions> = {}) {
  return createLinkRewriter({ from: API, to: GATE, bodyPath: () => true, ...overrides });
}

/** Sends `text` through in pieces of `size` bytes and puts what comes out back together. */
async function through(text: string | Uint8Array, size: number, overrides: Partial<LinkRewriterOptions> = {}) {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  });
  return new Uint8Array(await new Response(rewriter(overrides).body(source) as BodyInit).arrayBuffer());
}

const text = async (...args: Parameters<typeof through>) => new TextDecoder().decode(await through(...args));

describe("links in a body", () => {
  it("lead back through the gate, wherever a chunk happens to end", async () => {
    const page = JSON.stringify({ next: `${API}/v1/users?page=2&limit=5`, count: 1, self: `${API}/v1/users/7` });
    const wanted = JSON.stringify({ next: `${GATE}/v1/users?page=2&limit=5`, count: 1, self: `${GATE}/v1/users/7` });
    for (const size of [1, 2, 3, 7, 16, 1_000]) expect(await text(page, size), `chunks of ${size}`).toBe(wanted);
  });

  it("are found when the JSON escapes its slashes, and stay escaped", async () => {
    expect(await text(String.raw`{"next":"https:\/\/api.example.com\/v1\/a?b=1"}`, 5)).toBe(
      String.raw`{"next":"https:\/\/gate.example.com\/v1\/a?b=1"}`,
    );
  });

  it("are found when the API writes http for https, as one behind a proxy often does", async () => {
    expect(await text(`"http://api.example.com/v1/a"`, 100)).toBe(`"${GATE}/v1/a"`);
  });

  it("are left alone when they belong to someone else", async () => {
    for (const link of [
      "https://api.example.community/v1/a",
      "https://api.example.com.evil.example/v1/a",
      "https://api.example.com:8443/v1/a",
      "https://api.example.com@evil.example/v1/a",
      "https://docs.example.com/v1/a",
      "https://apiXexample.com/v1/a",
    ]) {
      expect(await text(JSON.stringify({ link }), 9), link).toBe(JSON.stringify({ link }));
    }
  });

  it("are left alone when they lead to something that is not on sale", async () => {
    const bodyPath = (path: string) => path.startsWith("/v1/");
    const page = `{"next":"${API}/v1/a","terms":"${API}/legal","home":"${API}"}`;
    expect(await text(page, 11, { bodyPath })).toBe(`{"next":"${GATE}/v1/a","terms":"${API}/legal","home":"${API}"}`);
  });

  it("lose the API's base path, which the gate adds back", async () => {
    const from = `${API}/base`;
    expect(await text(`{"a":"${API}/base/v1/a","b":"${API}/based/v1/a","c":"${API}/base"}`, 8, { from })).toBe(
      `{"a":"${GATE}/v1/a","b":"${API}/based/v1/a","c":"${GATE}"}`,
    );
  });

  it("lose it as well when the API writes the gate's own host in front of it", async () => {
    const page = `{"a":"${GATE}/base/v1/a","b":"http://gate.example.com/base/v1/a","c":"https://other.example/base/v1/a"}`;
    expect(await text(page, 8, { from: `${API}/base` })).toBe(
      `{"a":"${GATE}/v1/a","b":"${GATE}/v1/a","c":"https://other.example/base/v1/a"}`,
    );
  });

  it("do not disturb anything else in the body, whatever its encoding", async () => {
    const noise = Uint8Array.from({ length: 4_000 }, (_, index) => (index * 7919) % 256);
    for (const size of [1, 13, 4_000]) expect(await through(noise, size)).toEqual(noise);
    const words = `{"name":"Zoë 日本語 🙂","url":"${API}/v1/日本"}`;
    expect(await text(words, 1)).toBe(`{"name":"Zoë 日本語 🙂","url":"${GATE}/v1/日本"}`);
  });

  // Held for ever, one enormous string would be a way to make the gate keep a whole answer in memory.
  it("do not hold up a long string that has no link in it", async () => {
    const long = `"${"a".repeat(50_000)}"`;
    const passed: number[] = [];
    let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
    const source = new ReadableStream<Uint8Array>({ start: (controller) => void (feed = controller) });
    const reader = rewriter().body(source).getReader();
    feed?.enqueue(new TextEncoder().encode(long.slice(0, 40_000)));
    passed.push((await reader.read()).value?.byteLength ?? 0);
    expect(passed[0]).toBe(40_000);
  });
});

describe("links in a header", () => {
  it("lead back through the gate, in Location and in every part of Link", () => {
    const links = rewriter();
    const asked = `${API}/v1/users?page=1`;
    expect(links.header("location", `${API}/v1/users/7#top`, asked)).toBe(`${GATE}/v1/users/7#top`);
    expect(links.header("location", "/v1/other", asked)).toBe(`${GATE}/v1/other`);
    expect(links.header("location", "?page=2", asked)).toBe(`${GATE}/v1/users?page=2`);
    expect(links.header("link", `<${API}/v1/users?page=2>; rel="next", </v1/users?page=9>; rel="last"`, asked)).toBe(
      `<${GATE}/v1/users?page=2>; rel="next", <${GATE}/v1/users?page=9>; rel="last"`,
    );
  });

  it("are left alone when they belong to someone else, or are not links", () => {
    const links = rewriter({ from: `${API}/base` });
    for (const value of ["https://cdn.example.net/file?sig=1", `${API}/other`, "mailto:a@example.com", "http://["]) {
      expect(links.header("location", value, `${API}/base/v1`), value).toBe(value);
    }
  });
});

describe("a link outside the API's base path", () => {
  it("does not tell a buyer where the API is, if that is somewhere only the seller can reach", () => {
    for (const host of [
      "127.0.0.1:3000",
      "10.0.0.5",
      "172.20.0.3:8080",
      "192.168.1.9",
      "100.64.0.1",
      "169.254.1.1",
      "[::1]:3000",
      "[fd00::5]",
      "api:8080",
      "localhost:3000",
      "api.internal",
      "api.prod.svc.cluster.local",
    ]) {
      const links = rewriter({ from: `http://${host}/base` });
      expect(links.header("location", `http://${host}/other`, `http://${host}/base/v1`), host).toBe(`${GATE}/other`);
    }
  });

  it("is left alone when it works as it is", () => {
    for (const host of ["api.example.com", "172.32.0.1", "100.128.0.1", "11.0.0.1", "[2001:db8::1]"]) {
      const links = rewriter({ from: `https://${host}/base` });
      const link = `https://${host}/other`;
      expect(links.header("location", link, `https://${host}/base/v1`), host).toBe(link);
    }
  });
});

describe("which bodies are changed", () => {
  const answer = (headers: Record<string, string>, status = 200) => new Response("{}", { status, headers });

  it("is JSON, and nothing else", () => {
    for (const type of ["application/json", "application/json; charset=utf-8", "application/problem+json"]) {
      expect(hasRewritableBody(answer({ "content-type": type })), type).toBe(true);
    }
    for (const type of ["text/html", "image/png", "application/x-ndjson", "text/event-stream", "application/jsonp"]) {
      expect(hasRewritableBody(answer({ "content-type": type })), type).toBe(false);
    }
  });

  it("is not one that carries a checksum, a signature or only part of a file", () => {
    const json = { "content-type": "application/json" };
    expect(hasRewritableBody(answer({ ...json, "content-digest": "sha-256=:x:" }))).toBe(false);
    expect(hasRewritableBody(answer({ ...json, signature: "sig1=:x:" }))).toBe(false);
    expect(hasRewritableBody(answer(json, 206))).toBe(false);
    expect(hasRewritableBody(answer({ ...json, "content-encoding": "x-custom" }))).toBe(false);
    expect(hasRewritableBody(answer({ ...json, "content-encoding": "gzip" }))).toBe(true);
    expect(hasRewritableBody(new Response(null, { status: 204, headers: json }))).toBe(false);
  });
});
