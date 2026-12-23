import { describe, expect, it } from "vitest";
import type { BypassCheck } from "../src/detect.ts";
import { buildRoutingReport, formatRoutingReport } from "../src/report.ts";
import type { SourceCheck } from "../src/source-check.ts";

const PASSING_SOURCE: SourceCheck = {
  service: "https://api.ipify.org",
  routedSourceDiffersFromDirect: true,
  routedSourceRole: "active-exit-gateway" as const,
  directSource: "203.0.0.0/16",
  routedSource: "198.51.0.0/16",
};

const PASSING_BYPASS: BypassCheck = { pass: true, bypasses: [], counts: { setup: 3, app: 0 } };

const NOW = (): Date => new Date("2026-12-20T00:00:00.000Z");

describe("the report", () => {
  it("passes only when both halves of the proof hold", () => {
    const report = buildRoutingReport({
      routed: [{ destination: "gate.example.com:443", route: "nym", ms: 900, ok: true }],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.pass).toBe(true);
  });

  it("fails on a detected bypass", () => {
    const report = buildRoutingReport({
      routed: [],
      sourceAddress: PASSING_SOURCE,
      bypass: { pass: false, bypasses: [{ phase: "app", host: "gate.example.com" }], counts: { setup: 2, app: 1 } },
      now: NOW,
    });

    expect(report.pass).toBe(false);
  });

  it("fails when the routed leg left from this machine's own address", () => {
    const report = buildRoutingReport({
      routed: [],
      sourceAddress: { ...PASSING_SOURCE, routedSourceDiffersFromDirect: false },
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.pass).toBe(false);
  });

  // The exit set endpoint is marked unstable. A lookup that could not be made must not turn a
  // working tunnel into a failed report.
  it("still passes when the exit set could not be read", () => {
    const report = buildRoutingReport({
      routed: [],
      sourceAddress: { ...PASSING_SOURCE, routedSourceRole: "unknown" as const },
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.pass).toBe(true);
  });

  // A pass that did not read the exit set must not describe itself as having matched the address
  // against it. The claim is the part a reader takes away, and it is the part that was not earned.
  it("drops the gateway claim from its own prose when the exit set could not be read", () => {
    const unknown = buildRoutingReport({
      routed: [],
      sourceAddress: { ...PASSING_SOURCE, routedSourceRole: "unknown" as const },
      bypass: PASSING_BYPASS,
      now: NOW,
    });
    const read = buildRoutingReport({
      routed: [],
      sourceAddress: { ...PASSING_SOURCE, routedSourceRole: "active-exit-gateway" as const },
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(unknown.pass).toBe(true);
    expect(unknown.about).not.toContain("destination saw belongs to Nym's published set");
    expect(unknown.about).toContain("could not be");
    expect(unknown.about).toContain("NOT");
    expect(read.about).toContain("destination saw belongs to Nym's published set");

    // And the terminal table says so too, next to the value a reader would otherwise skip past.
    expect(formatRoutingReport(unknown)).toContain("could not be read, so this is not proven either way");
    expect(formatRoutingReport(read)).toContain("an active exit gateway");
  });

  it("passes a published node that is not an active exit gateway, and says which it was", () => {
    // The finding the old boolean could not express. A Nym node relayed the call, so the routed
    // leg did what it claims; whether Nym advertised that node as an exit is Nym's business.
    const report = buildRoutingReport({
      routed: [],
      sourceAddress: { ...PASSING_SOURCE, routedSourceRole: "published-node" as const },
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.pass).toBe(true);
    expect(report.about).toContain("though not to the active exit-gateway");
    expect(report.about).not.toContain("This run FAILED");
    expect(formatRoutingReport(report)).toContain("a published node, not in the active exit-gateway set");
  });

  it("fails when the address was in neither of Nym's lists", () => {
    const report = buildRoutingReport({
      routed: [],
      sourceAddress: { ...PASSING_SOURCE, routedSourceRole: "not-published" as const },
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.pass).toBe(false);
  });

  it("says when the run sent less cover traffic", () => {
    const base = { routed: [], sourceAddress: PASSING_SOURCE, bypass: PASSING_BYPASS, now: NOW };
    const reduced = buildRoutingReport({ ...base, coverTraffic: "reduced" });
    expect(reduced.coverTraffic).toBe("reduced");
    expect(formatRoutingReport(reduced)).toMatch(/Cover traffic {2}reduced/);
    expect("coverTraffic" in buildRoutingReport(base)).toBe(false);
  });

  it("leaves a call that got no answer out of the median, and still counts it", () => {
    const report = buildRoutingReport({
      routed: [
        { destination: "gate.example.com:443", route: "nym", ms: 24_000, ok: false },
        { destination: "gate.example.com:443", route: "nym", ms: 700, ok: true },
      ],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.flows[0]).toEqual({ destination: "gate.example.com:443", route: "nym", calls: 2, medianMs: 700 });
    expect(report.latency.routedMedianMs).toBe(700);
  });

  it("groups flows by destination with a median", () => {
    const report = buildRoutingReport({
      routed: [
        { destination: "gate.example.com:443", route: "nym", ms: 1_000, ok: true },
        { destination: "gate.example.com:443", route: "nym", ms: 3_000, ok: true },
        { destination: "gate.example.com:443", route: "nym", ms: 2_000, ok: true },
        { destination: "rpc.example.com:443", route: "nym", ms: 800, ok: true },
      ],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      tunnelSetupMs: 12_000,
      now: NOW,
    });

    expect(report.flows).toEqual([
      { destination: "gate.example.com:443", route: "nym", calls: 3, medianMs: 2_000 },
      { destination: "rpc.example.com:443", route: "nym", calls: 1, medianMs: 800 },
    ]);
    expect(report.latency).toEqual({ tunnelSetupMs: 12_000, routedMedianMs: 1_500 });
  });

  it("lists a declared direct flow with its reason", () => {
    const report = buildRoutingReport({
      routed: [],
      declaredDirect: [
        { destination: "relayer.testnet.zama.org:443", reason: "the SDK exposes no fetch hook", calls: 2 },
      ],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.flows[0]).toEqual({
      destination: "relayer.testnet.zama.org:443",
      route: "direct",
      reason: "the SDK exposes no fetch hook",
      calls: 2,
    });
  });

  // A file called routing-report.json with pass: true invites a stronger reading than the evidence
  // supports, so the limits travel with it.
  it("carries its own caveat", () => {
    const report = buildRoutingReport({
      routed: [],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.about).toMatch(/nothing about mixing/);
    expect(report.about).toMatch(/self-attestation/);
  });

  it("holds no full address and no request content", () => {
    const report = buildRoutingReport({
      routed: [{ destination: "gate.example.com:443", route: "nym", ms: 900, ok: true }],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    const serialized = JSON.stringify(report);
    // Every IPv4-shaped string in the file is a truncated network, never a full address.
    expect(serialized).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?!\/16)/);
    expect(serialized).toContain("203.0.0.0/16");
  });

  it("summarizes direct latency from the declared flows, which is all there is to compare against", () => {
    const report = buildRoutingReport({
      routed: [
        { destination: "gate.example.com:443", route: "nym", ms: 800, ok: true },
        { destination: "gate.example.com:443", route: "nym", ms: 1_200, ok: true },
      ],
      declaredDirect: [
        { destination: "api.ipify.org:443", reason: "the direct leg of the source check", calls: 1, medianMs: 120 },
      ],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.latency.routedMedianMs).toBe(1_000);
    expect(report.latency.directMedianMs).toBe(120);
  });

  it("leaves direct latency out when no declared flow was timed", () => {
    const report = buildRoutingReport({
      routed: [{ destination: "gate.example.com:443", route: "nym", ms: 900, ok: true }],
      declaredDirect: [{ destination: "api.ipify.org:443", reason: "the direct leg of the source check", calls: 1 }],
      sourceAddress: PASSING_SOURCE,
      bypass: PASSING_BYPASS,
      now: NOW,
    });

    expect(report.latency.directMedianMs).toBeUndefined();
  });

  it("prints a table a reader can scan", () => {
    const text = formatRoutingReport(
      buildRoutingReport({
        routed: [{ destination: "gate.example.com:443", route: "nym", ms: 900, ok: true }],
        sourceAddress: PASSING_SOURCE,
        bypass: PASSING_BYPASS,
        tunnelSetupMs: 9_000,
        now: NOW,
      }),
    );

    expect(text).toContain("Routing report  PASS");
    expect(text).toContain("nym    gate.example.com:443");
    expect(text).toContain("in Nym's lists:      an active exit gateway");
    expect(text).toContain("Tunnel setup  9000ms");
  });

  // The bypass this package exists to catch is a connection made straight to an address, with no
  // DNS lookup to match a hostname against. The printed table has to name it as that rather than
  // leave a blank where the host would go.
  it("names a bypass that never looked a hostname up", () => {
    const text = formatRoutingReport(
      buildRoutingReport({
        routed: [{ destination: "gate.example.com:443", route: "nym", ms: 900, ok: true }],
        sourceAddress: PASSING_SOURCE,
        bypass: {
          pass: false,
          bypasses: [{ address: "203.0.113.x", port: 443, phase: "app" }],
          counts: { setup: 1, app: 1 },
        },
        now: NOW,
      }),
    );

    expect(text).toContain("Routing report  FAIL");
    expect(text).toContain("no DNS lookup");
    expect(text).toContain("203.0.113.x");
  });
});
