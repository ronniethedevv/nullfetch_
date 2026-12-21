import { createPublicClient } from "viem";
import { bscTestnet } from "viem/chains";
import { describe, expect, it, vi } from "vitest";
import { nymHttpTransport } from "../src/transport.ts";

function rpcAnswer(result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("the viem transport", () => {
  it("sends chain reads through the routed fetch", async () => {
    const routed = vi.fn(async (_input: unknown, _init?: RequestInit) => rpcAnswer("0x10"));
    const client = createPublicClient({
      chain: bscTestnet,
      transport: nymHttpTransport("https://rpc.example.com", routed as unknown as typeof globalThis.fetch),
    });

    expect(await client.getBlockNumber()).toBe(16n);
    expect(routed.mock.calls.length).toBe(1);
  });

  it("refuses an RPC URL the mixnet cannot carry", () => {
    expect(() => nymHttpTransport("http://rpc.example.com", globalThis.fetch)).toThrow(/HTTPS on port 443/);
  });

  // viem's retry would re-send a call the tunnel may already have delivered, and for a write that
  // means a second transaction attempt from a different exit.
  it("does not retry", async () => {
    const routed = vi.fn(async () => new Response("", { status: 500 }));
    const client = createPublicClient({
      chain: bscTestnet,
      transport: nymHttpTransport("https://rpc.example.com", routed as unknown as typeof globalThis.fetch),
    });

    await expect(client.getBlockNumber()).rejects.toThrow();

    expect(routed.mock.calls.length).toBe(1);
  });

  // The gate charges per HTTP request, so a batched transport would put several calls in one
  // request and underpay a NullFetch seller.
  it("does not batch", async () => {
    const routed = vi.fn(async () => rpcAnswer("0x10"));
    const client = createPublicClient({
      chain: bscTestnet,
      transport: nymHttpTransport("https://rpc.example.com", routed as unknown as typeof globalThis.fetch),
    });

    await Promise.all([client.getBlockNumber(), client.getChainId()]);

    expect(routed.mock.calls.length).toBe(2);
  });
});
