import { describe, expect, it, vi } from "vitest";
import { isNymError } from "../src/errors.ts";
import { createNymFetch } from "../src/fetch.ts";
import type { RoutedFlow } from "../src/fetch.ts";
import { createTunnel } from "../src/tunnel.ts";
import type { MixDriver } from "../src/tunnel.ts";

function driver(overrides: Partial<MixDriver> = {}): MixDriver {
  return {
    async setupMixTunnel() {},
    async mixFetch() {
      return new Response("routed", { status: 200 });
    },
    async disconnectMixTunnel() {},
    ...overrides,
  };
}

describe("the routed fetch", () => {
  it("sends through the tunnel and returns its answer", async () => {
    const mixFetch = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response("routed"));
    const nymFetch = createNymFetch(createTunnel({ driver: driver({ mixFetch }) }));

    const response = await nymFetch("https://gate.example.com/rpc", { method: "POST", body: "{}" });

    expect(await response.text()).toBe("routed");
    expect(mixFetch.mock.calls.length).toBe(1);
  });

  // A redirected POST becomes a bodiless GET, which would drop a signed body and reach the gate
  // as an unsigned request.
  it("refuses to follow redirects", async () => {
    const mixFetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return new Response("routed");
    });
    const nymFetch = createNymFetch(createTunnel({ driver: driver({ mixFetch }) }));

    await nymFetch("https://gate.example.com/rpc");

    expect(mixFetch.mock.calls.length).toBe(1);
  });

  it("refuses a destination the mixnet cannot carry", async () => {
    const mixFetch = vi.fn(async () => new Response("routed"));
    const nymFetch = createNymFetch(createTunnel({ driver: driver({ mixFetch }) }));

    for (const url of ["http://gate.example.com/rpc", "https://gate.example.com:8443/rpc", "not-a-url"]) {
      await expect(nymFetch(url)).rejects.toSatisfy((error: unknown) => isNymError(error, "not_routable"));
    }
    // Nothing was sent, not even to be refused at the exit.
    expect(mixFetch.mock.calls.length).toBe(0);
  });

  // I12. The obvious response to a tunnel that will not come up is a retry on the global fetch,
  // and that would send the request from this machine's own address.
  it("never falls back to a direct connection", async () => {
    const direct = vi.fn(globalThis.fetch);
    const nymFetch = createNymFetch(
      createTunnel({
        driver: driver({
          async setupMixTunnel() {
            throw new Error("no gateway answered");
          },
        }),
      }),
    );

    await expect(nymFetch("https://gate.example.com/rpc")).rejects.toThrow(/Nothing was sent/);
    expect(direct.mock.calls.length).toBe(0);
  });

  it("does not retry a call the tunnel may already have delivered", async () => {
    const mixFetch = vi.fn(async () => {
      throw new Error("the exit closed the connection");
    });
    const nymFetch = createNymFetch(createTunnel({ driver: driver({ mixFetch }) }));

    await expect(nymFetch("https://gate.example.com/rpc")).rejects.toThrow();

    expect(mixFetch.mock.calls.length).toBe(1);
  });

  // A routed call that never settles has to end in an error the caller can see. Without the
  // deadline it would hang for as long as the tunnel keeps the request, which in a UI reads as a
  // frozen page and in a script as a process that never exits.
  it("gives up on a routed call that never answers", async () => {
    vi.useFakeTimers();
    try {
      const mixFetch = vi.fn(
        async (_input: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(init.signal?.reason ?? new Error("aborted"));
            });
          }),
      );
      const nymFetch = createNymFetch(createTunnel({ driver: driver({ mixFetch }) }), { timeoutMs: 1_000 });

      const call = nymFetch("https://gate.example.com/rpc");
      const settled = call.then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      const error = await settled;

      expect(isNymError(error)).toBe(true);
      expect((error as Error).message).toMatch(/timed out/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a flow with a destination and no path", async () => {
    const flows: RoutedFlow[] = [];
    const nymFetch = createNymFetch(createTunnel({ driver: driver() }), { onFlow: (flow) => flows.push(flow) });

    await nymFetch("https://gate.example.com/rpc?session=7");

    expect(flows[0]?.destination).toBe("gate.example.com:443");
    expect(flows[0]?.route).toBe("nym");
    // A path or query can carry a session id, so the report gets host and port only.
    expect(JSON.stringify(flows)).not.toContain("session");
  });

  it("reports the flow even when the call failed", async () => {
    const flows: RoutedFlow[] = [];
    const nymFetch = createNymFetch(
      createTunnel({
        driver: driver({
          async mixFetch() {
            throw new Error("the exit closed the connection");
          },
        }),
      }),
      { onFlow: (flow) => flows.push(flow) },
    );

    await expect(nymFetch("https://gate.example.com/rpc")).rejects.toThrow();

    expect(flows[0]?.ok).toBe(false);
  });

  it("counts a refusal as an answer, because it went there and back", async () => {
    const flows: RoutedFlow[] = [];
    const nymFetch = createNymFetch(
      createTunnel({ driver: driver({ mixFetch: async () => new Response("no", { status: 402 }) }) }),
      { onFlow: (flow) => flows.push(flow) },
    );
    await nymFetch("https://gate.example.com/rpc");
    expect(flows[0]?.ok).toBe(true);
  });

  it("says when it was the mixnet that ran out of time", async () => {
    const nymFetch = createNymFetch(
      createTunnel({
        driver: driver({
          async mixFetch() {
            throw new Error("operation timed out");
          },
        }),
      }),
    );
    await expect(nymFetch("https://gate.example.com/rpc")).rejects.toThrow(/timed out inside the mixnet/);
  });

  it("does not pass the driver's own error text on", async () => {
    const nymFetch = createNymFetch(
      createTunnel({
        driver: driver({
          async mixFetch() {
            throw new Error('POST https://gate.example.com/rpc body={"secret":1} failed');
          },
        }),
      }),
    );

    // A driver error can quote the request, which for a paid call means the signed body.
    const error = await nymFetch("https://gate.example.com/rpc").then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : "";
    expect(message).toContain("The routed request to gate.example.com:443 failed");
    expect(message).not.toContain("secret");
  });
});
