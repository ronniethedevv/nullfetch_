import { describe, expect, it, vi } from "vitest";
import { ECHO_SERVICES, EXIT_SET_URL } from "@nullfetch/nym";
import type { BypassDetector, MixDriver, SourceCheck } from "@nullfetch/nym";
import { runAgent } from "../src/agent.ts";
import { parseOptions } from "../src/options.ts";

const SESSION = "7:0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const VAULT = "0x1111111111111111111111111111111111111111";
const GATE = "https://demo.example.com";

function options(argv: string[] = []) {
  return parseOptions(["--gate", GATE, "--delay", "0", ...argv], { NULLFETCH_SESSION: SESSION, NF_VAULT: VAULT });
}

function answering(responses: Array<() => Response>): MixDriver & { calls: number } {
  const driver = {
    calls: 0,
    async setupMixTunnel() {},
    async mixFetch(input: string | URL | Request) {
      // The free request that opens the way, which only its own test is about.
      if (String(input).endsWith("/nf/whoami")) return new Response("{}");
      const make = responses[Math.min(driver.calls, responses.length - 1)];
      driver.calls += 1;
      if (make === undefined) throw new Error("no response configured");
      return make();
    },
    async disconnectMixTunnel() {},
  };
  return driver as MixDriver & { calls: number };
}

function ok(result: string): () => Response {
  return () =>
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
}

function refusal(code: string, status: number): () => Response {
  return () =>
    new Response(JSON.stringify({ error: code }), { status, headers: { "content-type": "application/json" } });
}

const CLEAN_DETECTOR: BypassDetector = {
  enterAppPhase() {},
  connections: () => [],
  check: () => ({ pass: true, bypasses: [], counts: { setup: 2, app: 0 } }),
  stop() {},
};

const GOOD_SOURCE = async (): Promise<SourceCheck> => ({
  service: "https://api.ipify.org",
  routedSourceDiffersFromDirect: true,
  routedSourceRole: "active-exit-gateway" as const,
  directSource: "203.0.0.0/16",
  routedSource: "198.51.0.0/16",
});

describe("an agent run", () => {
  it("spends the calls it was asked for and reports them", async () => {
    const driver = answering([ok("0x10")]);
    const result = await runAgent({
      options: options(["--calls", "3"]),
      driver,
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    expect(result.callsServed).toBe(3);
    expect(result.stopped).toEqual({ kind: "finished" });
    expect(result.ok).toBe(true);
    expect(driver.calls).toBe(3);
  });

  it("reaches the seller for free before it pays for anything", async () => {
    const paths: string[] = [];
    const driver = answering([ok("0x10")]);
    const send = driver.mixFetch.bind(driver);
    driver.mixFetch = async (input, init) => {
      paths.push(new URL(String(input)).pathname);
      return send(input, init);
    };
    await runAgent({
      options: options(["--calls", "2"]),
      driver,
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });
    expect(paths).toEqual(["/nf/whoami", "/rpc", "/rpc"]);
  });

  // A spent prepaid session is the expected ending, not a failure.
  it("stops when the allowance runs out", async () => {
    const result = await runAgent({
      options: options(["--calls", "5"]),
      driver: answering([ok("0x10"), ok("0x11"), refusal("allowance_exhausted", 402)]),
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    expect(result.callsServed).toBe(2);
    expect(result.stopped).toEqual({ kind: "gate_refused", code: "allowance_exhausted" });
    expect(result.ok).toBe(true);
  });

  it("stops when the buyer revokes the session", async () => {
    const result = await runAgent({
      options: options(["--calls", "5"]),
      driver: answering([ok("0x10"), refusal("session_revoked", 403)]),
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    expect(result.stopped).toEqual({ kind: "gate_refused", code: "session_revoked" });
    expect(result.callsServed).toBe(1);
  });

  // Aborting does not cancel a request already inside the tunnel, so the gate may have served and
  // metered a call the agent never saw an answer to.
  it("never repeats a paid call", async () => {
    const driver = answering([
      () => {
        throw new Error("the exit closed the connection");
      },
    ]);
    const result = await runAgent({
      options: options(["--calls", "5"]),
      driver,
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    expect(driver.calls).toBe(1);
    expect(result.stopped.kind).toBe("error");
    expect(result.ok).toBe(false);
  });

  it("fails the run on a detected bypass, whatever else went right", async () => {
    const leaking: BypassDetector = {
      ...CLEAN_DETECTOR,
      check: () => ({
        pass: false,
        bypasses: [{ phase: "app", host: "demo.example.com" }],
        counts: { setup: 2, app: 1 },
      }),
    };
    const result = await runAgent({
      options: options(["--calls", "1"]),
      driver: answering([ok("0x10")]),
      detector: leaking,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    expect(result.callsServed).toBe(1);
    expect(result.report?.pass).toBe(false);
    expect(result.ok).toBe(false);
  });

  it("replaces an exit that sends nothing back, and says what was reached to build the tunnel", async () => {
    vi.useFakeTimers();
    try {
      const restart = vi.fn();
      const lookUp = vi.fn(() => (restart.mock.calls.length === 0 ? new Promise(() => {}) : Promise.resolve()));
      const lines: string[] = [];
      const running = runAgent({
        options: options(["--calls", "1"]),
        driver: {
          ...answering([ok("0x10")]),
          lookUp,
          restart,
          connections: async () => [{ phase: "setup", host: "entry.example.com", port: 443 }],
        },
        detector: { ...CLEAN_DETECTOR, check: () => ({ pass: true, bypasses: [], counts: { setup: 0, app: 0 } }) },
        sourceCheck: GOOD_SOURCE,
        log: (line) => lines.push(line),
      });
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await running;

      expect(lookUp).toHaveBeenCalledTimes(2);
      expect(lines).toContain("that exit sent nothing back, trying another");
      expect(result.ok).toBe(true);
      expect(result.report?.bypass.counts.setup).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails the run when the routed leg left from this machine's own address", async () => {
    const result = await runAgent({
      options: options(["--calls", "1"]),
      driver: answering([ok("0x10")]),
      detector: CLEAN_DETECTOR,
      sourceCheck: async () => ({ routedSourceDiffersFromDirect: false, routedSourceRole: "unknown" as const }),
      log: () => {},
    });

    expect(result.ok).toBe(false);
  });

  it("fails the run when the tunnel never came up, and sends nothing", async () => {
    const mixFetch = vi.fn(async () => ok("0x10")());
    const result = await runAgent({
      options: options(["--calls", "3"]),
      driver: {
        mixFetch,
        async setupMixTunnel() {
          throw new Error("no gateway answered");
        },
        async disconnectMixTunnel() {},
      } as unknown as MixDriver,
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    }).catch((error: unknown) => error);

    expect(result).toBeInstanceOf(Error);
    expect(mixFetch.mock.calls.length).toBe(0);
  });

  it("declares the Zama relayer as a direct flow in the report", async () => {
    const result = await runAgent({
      options: options(["--calls", "1"]),
      driver: answering([ok("0x10")]),
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    const direct = result.report?.flows.find((flow) => flow.route === "direct");
    expect(direct?.destination).toBe("relayer.testnet.zama.org:443");
    expect(direct?.reason).toMatch(/no fetch hook/);
  });

  // The detector fails a run on any app-phase connection it was not told about, and the Routing
  // Report's own comparison leg makes several: the exit set and every echo service. Declaring only
  // the relayer made `--route nym` fail its own check whatever the tunnel did, so this pins the
  // declaration against the constants the check actually reads.
  it("declares every host its own routing check contacts directly", async () => {
    const result = await runAgent({
      options: options(["--calls", "1"]),
      driver: answering([ok("0x10")]),
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: () => {},
    });

    const declared = (result.report?.flows ?? [])
      .filter((flow) => flow.route === "direct")
      .map((flow) => flow.destination);

    for (const service of [EXIT_SET_URL, ...ECHO_SERVICES]) {
      expect(declared).toContain(`${new URL(service).hostname}:443`);
    }
  });

  describe("in direct mode", () => {
    it("makes no routing claim", async () => {
      const directFetch = vi.fn(async (_input: unknown, _init?: RequestInit) => ok("0x10")());
      const result = await runAgent({
        options: options(["--route", "direct", "--calls", "2"]),
        directFetch: directFetch as unknown as typeof globalThis.fetch,
        log: () => {},
      });

      expect(result.callsServed).toBe(2);
      expect(result.report).toBe(undefined);
      expect(result.flows).toEqual([]);
      expect(directFetch.mock.calls.length).toBe(2);
    });
  });

  it("logs no session key and no request body", async () => {
    const lines: string[] = [];
    await runAgent({
      options: options(["--calls", "1"]),
      driver: answering([ok("0x10")]),
      detector: CLEAN_DETECTOR,
      sourceCheck: GOOD_SOURCE,
      log: (line) => lines.push(line),
    });

    const text = lines.join("\n");
    expect(text).not.toContain("0x59c6995e");
    expect(text).not.toContain("jsonrpc");
    expect(text).toContain("session 7");
  });
});
