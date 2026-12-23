import { describe, expect, it, vi } from "vitest";
import { remember, watchForRefusals } from "../src/runner.ts";

describe("the price on the free page", () => {
  // Anyone can load that page, so without this anyone could use up the seller's RPC allowance.
  it("is read from the chain at most once a minute, however often it is asked for", async () => {
    let clock = 0;
    const read = vi.fn(async () => 2_000n);
    const price = remember(1_000n, read, () => clock);

    for (let i = 0; i < 100; i += 1) expect(await price()).toBe(1_000n);
    expect(read.mock.calls.length).toBe(0);

    clock = 60_000;
    expect(await price()).toBe(2_000n);
    for (let i = 0; i < 100; i += 1) await price();
    expect(read.mock.calls.length).toBe(1);
  });

  it("stays as it was when the chain cannot be read", async () => {
    let clock = 0;
    const price = remember(
      1_000n,
      async () => {
        throw new Error("rpc down");
      },
      () => clock,
    );

    clock = 60_000;
    expect(await price()).toBe(1_000n);
  });
});

describe("what the seller is told about their own API", () => {
  async function linesFor(asked: string, response: () => Response, times = 1): Promise<string[]> {
    const lines: string[] = [];
    const watched = watchForRefusals((async () => response()) as unknown as typeof globalThis.fetch, (line) =>
      lines.push(line),
    );
    for (let i = 0; i < times; i += 1) await watched(asked);
    return lines;
  }
  const moved = (location: string) => () => new Response(null, { status: 301, headers: { location } });

  it("is that it turned the gate away, once and not for every call", async () => {
    const lines = await linesFor("https://api.example.com/v1/a", () => new Response("", { status: 401 }), 5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/NF_UPSTREAM_HEADERS/);
  });

  it("is that it only answers over https, when that is why nothing gets through", async () => {
    const asked = "http://api.example.com/v1/a";
    expect((await linesFor(asked, moved("https://api.example.com/v1/a")))[0]).toMatch(/Put https in NF_UPSTREAM_URL/);
    expect(await linesFor(asked, moved("https://api.example.com/v1/b"))).toEqual([]);
    expect(await linesFor(asked, () => new Response("ok"))).toEqual([]);
  });
});
