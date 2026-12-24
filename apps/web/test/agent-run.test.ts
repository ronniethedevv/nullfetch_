import { describe, expect, it } from "vitest";
import { GATE_ERROR_CODES } from "@nullfetch/client";
import { NymError } from "../../../packages/nym/src/errors.ts";
import type { RoutedFlow } from "../../../packages/nym/src/fetch.ts";
import {
  buildPageReport,
  callFailure,
  classifyRefusals,
  compareSourceAddress,
  comparisonSentence,
  gateError,
  reportVerdict,
  routingLine,
  sendTestCall,
} from "../src/agent/run.ts";
import type { DirectRefusal } from "../src/agent/run.ts";

const VAULT = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207" as const;
// The same well-known test key the gate's tests sign with. It controls nothing, and here it signs
// a request to a fake server, so it never touches a chain.
const SESSION = "1:0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function text(value: string): Response {
  return new Response(value, { status: 200, headers: { "content-type": "text/plain" } });
}

const FLOW = (ms: number, ok = true): RoutedFlow => ({ destination: "demo.example:443", route: "nym", ms, ok });

describe("sending a test call", () => {
  it("signs the request and reports the block the seller returned", async () => {
    const seen: { url?: string; headers?: Record<string, string> } = {};
    const result = await sendTestCall({
      session: SESSION,
      origin: "https://demo.example",
      chainId: 97,
      vault: VAULT,
      route: "nym",
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.url = String(input);
        seen.headers = init?.headers as Record<string, string>;
        return json({ jsonrpc: "2.0", id: 1, result: "0x8ebf1b9" });
      }) as typeof globalThis.fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.blockNumber).toBe(0x8ebf1b9n);
    expect(seen.url).toBe("https://demo.example/rpc");
    // NF-REQ-1's four headers, so a change in the client that dropped one fails here too.
    expect(Object.keys(seen.headers ?? {})).toEqual(
      expect.arrayContaining(["x-nf-session", "x-nf-ts", "x-nf-nonce", "x-nf-sig"]),
    );
  });

  it("finds the seller with a free request before it signs a paid one", async () => {
    const urls: string[] = [];
    const stages: string[] = [];
    const result = await sendTestCall({
      session: SESSION,
      origin: "https://demo.example",
      chainId: 97,
      vault: VAULT,
      route: "nym",
      onStage: (stage) => stages.push(stage),
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        urls.push(String(input));
        // The free one carries nothing that names the session.
        if (urls.length === 1) expect(JSON.stringify(init?.headers ?? {})).not.toMatch(/x-nf-/i);
        return json({ jsonrpc: "2.0", id: 1, result: "0x1" });
      }) as typeof globalThis.fetch,
    });

    expect(result.ok).toBe(true);
    expect(urls).toEqual(["https://demo.example/nf/whoami", "https://demo.example/rpc"]);
    expect(stages).toEqual(["finding", "sending"]);
  });

  it("sends no paid call when the seller cannot be found", async () => {
    const urls: string[] = [];
    const result = await sendTestCall({
      session: SESSION,
      origin: "https://demo.example",
      chainId: 97,
      vault: VAULT,
      route: "nym",
      fetchImpl: (async (input: string | URL | Request) => {
        urls.push(String(input));
        throw new Error("no answer");
      }) as typeof globalThis.fetch,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/was not sent and nothing was charged/);
    expect(result.unreached).toBe(true);
    expect(urls.some((url) => url.endsWith("/rpc"))).toBe(false);
  });

  it("sends a paid call once, and says it may have been charged for when no answer comes", async () => {
    let paid = 0;
    const result = await sendTestCall({
      session: SESSION,
      origin: "https://demo.example",
      chainId: 97,
      vault: VAULT,
      route: "nym",
      fetchImpl: (async (input: string | URL | Request) => {
        if (String(input).endsWith("/nf/whoami")) return json({});
        paid += 1;
        throw new NymError("tunnel_not_ready", "The routed request to demo.example:443 failed. It was not repeated.");
      }) as typeof globalThis.fetch,
    });

    expect(paid).toBe(1);
    expect(result.unreached).toBeUndefined();
    expect(result.message).toMatch(/may still have received it and charged/);
  });

  it("refuses to route a call to plain http, which would be readable at the exit", async () => {
    const result = await sendTestCall({
      session: SESSION,
      origin: "http://127.0.0.1:8787",
      chainId: 97,
      vault: VAULT,
      route: "nym",
      fetchImpl: (async () => json({})) as typeof globalThis.fetch,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/readable at the exit/);
  });

  it("turns the guard's refusal into a sentence about why the page works that way", async () => {
    const result = await sendTestCall({
      session: SESSION,
      origin: "https://demo.example",
      chainId: 97,
      vault: VAULT,
      route: "direct",
      fetchImpl: (async () => {
        throw new Error("This host must only be reached through the tunnel, and this request was not.");
      }) as typeof globalThis.fetch,
    });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/only reach the seller through the mixnet/);
  });
});

describe("the gate's refusals in words", () => {
  it("says what to do about an exhausted allowance", () => {
    expect(gateError(402, { error: "allowance_exhausted" }).message).toMatch(/does not have enough of its budget left/);
  });

  it("keeps the status for a code it does not know", () => {
    const error = gateError(503, { error: "upstream_on_fire" });
    expect(error.message).toBe("The seller answered 503.");
    expect(error.code).toBe("upstream_on_fire");
  });

  it("keeps the status when the body is not a gate error at all", () => {
    expect(gateError(500, "<html>").code).toBeUndefined();
  });

  // The map used to be keyed by `string` and carried two codes no gate sends, `stale_timestamp`
  // and `nonce_seen`, while the real `stale_request` and `replay` fell through to "answered 401".
  // Keyed by the gate's own union, a gap is now a build error; this covers the values.
  it("has a sentence for every code the gate can answer with", () => {
    for (const code of GATE_ERROR_CODES) {
      const error = gateError(400, { error: code });
      expect(error.code).toBe(code);
      expect(error.message).not.toMatch(/^The seller answered/);
    }
  });

  it("explains the two that used to fall through", () => {
    expect(gateError(401, { error: "stale_request" }).message).toMatch(/clock/i);
    expect(gateError(409, { error: "replay" }).message).toMatch(/already sent/i);
  });
});

describe("transport failures", () => {
  it("names the policy when the browser refused the connection", () => {
    const message = callFailure(new Error("Refused to connect to 'https://demo.example/rpc'"), "direct");
    expect(message).toMatch(/security policy refused/);
  });

  it("says nothing was sent when the tunnel is down, because nothing falls back", () => {
    expect(callFailure(new Error("The tunnel did not come up."), "nym")).toMatch(/never retried directly/);
  });
});

describe("telling a deliberate refusal from a leak", () => {
  it("matches the page's own tally in order and calls the rest bypasses", () => {
    const refusals = classifyRefusals(["demo.example", "demo.example", "demo.example"], new Map([["demo.example", 2]]));
    expect(refusals.map((refusal) => refusal.deliberate)).toEqual([true, true, false]);
  });

  it("calls a refusal nobody asked for a bypass", () => {
    expect(classifyRefusals(["demo.example"], new Map())).toEqual([{ host: "demo.example", deliberate: false }]);
  });
});

describe("the routing line", () => {
  it("counts routed requests and says plainly that none went direct", () => {
    expect(routingLine([FLOW(900), FLOW(850)], [])).toBe("2 of 2 requests got an answer through the mixnet, 0 direct.");
  });

  it("counts a refusal separately, because nothing left the machine", () => {
    const refusals: DirectRefusal[] = [{ host: "demo.example", deliberate: true }];
    expect(routingLine([FLOW(900)], refusals)).toBe(
      "1 of 1 request got an answer through the mixnet, 0 direct. 1 direct attempt was refused.",
    );
  });

  it("says when a refusal was nobody's choice", () => {
    const refusals: DirectRefusal[] = [
      { host: "demo.example", deliberate: true },
      { host: "demo.example", deliberate: false },
    ];
    expect(routingLine([], refusals)).toMatch(/2 direct attempts were refused, 1 of which nobody asked for/);
  });

  it("starts from nothing", () => {
    expect(routingLine([], [])).toBe("No requests sent yet.");
  });

  // The comparison's echo leg goes out directly on purpose and is declared in the report. The line
  // used to say "0 direct" while that was true, which read as a claim the report contradicted.
  it("counts the direct calls the comparison made rather than claiming none", () => {
    expect(routingLine([FLOW(900)], [], 2)).toBe(
      "1 of 1 request got an answer through the mixnet, 2 direct on purpose, as the comparison's control.",
    );
  });

  it("says so even when nothing has been routed yet", () => {
    expect(routingLine([], [], 1)).toMatch(/1 direct on purpose/);
  });
});

describe("comparing your address with the one the seller saw", () => {
  const exitSet = [{ ip_addresses: ["198.51.100.7"] }];

  const directFetch = (async (input: string | URL | Request) =>
    String(input).includes("nym-nodes") ? json(exitSet) : text("203.0.113.9")) as typeof globalThis.fetch;

  it("asks the seller what it saw and looks the answer up in Nym's exit set", async () => {
    const comparison = await compareSourceAddress({
      directFetch,
      routedFetch: (async () =>
        json({ source: "198.51.100.7", truncated: "198.51.0.0/16" })) as typeof globalThis.fetch,
      sellerOrigin: "https://demo.example",
    });

    expect(comparison.yourAddress).toBe("203.0.113.9");
    expect(comparison.sellerSaw).toBe("198.51.100.7");
    expect(comparison.check.routedSourceDiffersFromDirect).toBe(true);
    expect(comparison.check.routedSourceRole).toBe("active-exit-gateway");
  });

  it("keeps only truncated addresses in the half that reaches the report", async () => {
    const comparison = await compareSourceAddress({
      directFetch,
      routedFetch: (async () => json({ source: "198.51.100.7" })) as typeof globalThis.fetch,
      sellerOrigin: "https://demo.example",
    });

    expect(comparison.check.directSource).toBe("203.0.0.0/16");
    expect(comparison.check.routedSource).toBe("198.51.0.0/16");
    expect(JSON.stringify(comparison.check)).not.toContain("203.0.113.9");
  });

  it("reports no comparison when the seller did not answer through the tunnel", async () => {
    const comparison = await compareSourceAddress({
      directFetch,
      routedFetch: (async () => {
        throw new Error("the tunnel is down");
      }) as typeof globalThis.fetch,
      sellerOrigin: "https://demo.example",
    });

    expect(comparison.check.routedSourceDiffersFromDirect).toBe(false);
    expect(comparison.check.note).toMatch(/did not answer \/nf\/whoami/);
    expect(comparisonSentence(comparison.check)).toMatch(/did not answer/);
  });

  // Seen in a real browser: both halves failed, and the page named only one of them.
  it("names both halves when neither answered", async () => {
    const down = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof globalThis.fetch;
    const { check, directCalls, unreached } = await compareSourceAddress({
      directFetch: down,
      routedFetch: down,
      sellerOrigin: "https://demo.example",
    });
    expect(comparisonSentence(check)).toMatch(/^Neither answered: .*your own address.*seller through the tunnel/);
    expect(directCalls).toBe(3);
    // What the console closes the tunnel on.
    expect(unreached).toBe(true);
  });

  it("still says what the seller saw when only your own address is missing", async () => {
    const comparison = await compareSourceAddress({
      directFetch: (async (input: string | URL | Request) => {
        if (String(input).includes("nym-nodes")) return json(exitSet);
        throw new TypeError("Failed to fetch");
      }) as typeof globalThis.fetch,
      routedFetch: (async () => json({ source: "198.51.100.7" })) as typeof globalThis.fetch,
      sellerOrigin: "https://demo.example",
    });
    expect(comparison.sellerSaw).toBe("198.51.100.7");
    expect(comparisonSentence(comparison.check)).toMatch(/^The seller answered, but .*upload.*blocker/);
    expect(comparison.unreached).toBeUndefined();
    // Half a comparison is not a finding, whatever the half says.
    expect(comparison.check.routedSourceDiffersFromDirect).toBe(false);
  });

  it("says plainly when both addresses are the same", () => {
    expect(
      comparisonSentence({
        routedSourceDiffersFromDirect: false,
        routedSourceRole: "unknown" as const,
        directSource: "203.0.0.0/16",
        routedSource: "203.0.0.0/16",
      }),
    ).toMatch(/Both addresses are the same/);
  });

  it("holds back the exit claim when Nym's list could not be read", () => {
    expect(
      comparisonSentence({
        routedSourceDiffersFromDirect: true,
        routedSourceRole: "unknown" as const,
        directSource: "203.0.0.0/16",
        routedSource: "198.51.0.0/16",
      }),
    ).toMatch(/could not be read to confirm/);
  });
});

describe("the page's routing report", () => {
  const source = {
    routedSourceDiffersFromDirect: true,
    routedSourceRole: "active-exit-gateway" as const,
    directSource: "203.0.0.0/16",
    routedSource: "198.51.0.0/16",
  };

  it("passes when every routed call went through and nothing tried to go round it", () => {
    const report = buildPageReport({
      flows: [FLOW(900), FLOW(1_100)],
      refusals: [],
      source,
      tunnelSetupMs: 8_200,
      directEchoMs: 120,
      echoService: "https://api.ipify.org",
    });

    expect(report.pass).toBe(true);
    expect(report.latency.routedMedianMs).toBe(1000);
    expect(report.latency.directMedianMs).toBe(120);
    expect(report.bypass.counts.app).toBe(0);
  });

  it("records a refusal the person chose as a direct flow with no calls, not as a bypass", () => {
    const report = buildPageReport({
      flows: [FLOW(900)],
      refusals: [{ host: "demo.example", deliberate: true }],
      source,
    });

    expect(report.pass).toBe(true);
    const direct = report.flows.find((flow) => flow.destination === "demo.example:443" && flow.route === "direct");
    expect(direct?.calls).toBe(0);
    expect(direct?.reason).toMatch(/refused it and nothing was sent/);
  });

  it("fails on a refusal nobody asked for, because something in the page tried to leak", () => {
    const report = buildPageReport({
      flows: [FLOW(900)],
      refusals: [{ host: "demo.example", deliberate: false }],
      source,
    });

    expect(report.pass).toBe(false);
    expect(report.bypass.bypasses).toEqual([{ host: "demo.example", phase: "app" }]);
  });

  it("carries no full address and no session key", () => {
    const serialized = JSON.stringify(
      buildPageReport({ flows: [FLOW(900)], refusals: [], source, echoService: "https://api.ipify.org" }),
    );
    expect(serialized).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?!\/16)/);
    expect(serialized).not.toContain(SESSION);
  });
});

describe("why a report did not pass", () => {
  const passing = buildPageReport({
    flows: [FLOW(900)],
    refusals: [],
    source: {
      routedSourceDiffersFromDirect: true,
      routedSourceRole: "active-exit-gateway" as const,
      directSource: "203.0.0.0/16",
      routedSource: "198.51.0.0/16",
    },
  });

  it("says so when everything passed", () => {
    expect(reportVerdict(passing)).toBe("Every check in this report passed.");
  });

  // A pass with an unread exit set must not be reported as every check passing: the lookup that
  // makes the address a Nym exit rather than merely a different address never happened.
  it("does not claim every check passed when the exit set could not be read", () => {
    const report = {
      ...passing,
      sourceAddress: { ...passing.sourceAddress, routedSourceRole: "unknown" as const },
    };

    const verdict = reportVerdict(report);
    expect(report.pass).toBe(true);
    expect(verdict).not.toBe("Every check in this report passed.");
    expect(verdict).toContain("could not be read");
    expect(verdict).toContain("unconfirmed");
  });

  it("names the missing comparison rather than sending the reader to a list that passed", () => {
    const report = buildPageReport({
      flows: [FLOW(900)],
      refusals: [],
      source: {
        routedSourceDiffersFromDirect: false,
        routedSourceRole: "unknown" as const,
        note: "The source address was not compared in this page session.",
      },
    });

    expect(reportVerdict(report)).toBe(
      "This report did not pass. The source address was not compared in this page session.",
    );
    expect(reportVerdict(report)).not.toMatch(/bypass/i);
  });

  it("names a bypass when there was one", () => {
    const report = buildPageReport({
      flows: [FLOW(900)],
      refusals: [{ host: "demo.example", deliberate: false }],
      source: {
        routedSourceDiffersFromDirect: true,
        routedSourceRole: "active-exit-gateway" as const,
        directSource: "203.0.0.0/16",
        routedSource: "198.51.0.0/16",
      },
    });

    expect(reportVerdict(report)).toBe("This report did not pass. 1 direct connection that nobody declared.");
  });
});
