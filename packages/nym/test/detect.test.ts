import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { classifyConnection, createBypassDetector } from "../src/detect.ts";
import type { DirectConnection } from "../src/detect.ts";

const detectors: ReturnType<typeof createBypassDetector>[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => {
  for (const detector of detectors.splice(0)) detector.stop();
  for (const server of servers.splice(0)) server.close();
});

function track(detector: ReturnType<typeof createBypassDetector>): ReturnType<typeof createBypassDetector> {
  detectors.push(detector);
  return detector;
}

function entry(overrides: Partial<DirectConnection & { loopback?: boolean }> = {}): DirectConnection & {
  loopback?: boolean;
} {
  return { phase: "app", ...overrides };
}

describe("classifying one connection", () => {
  // Setup reaches the nym-api and an entry gateway directly: that is how the tunnel is built, and
  // those hosts change per run, so the phase is what tells them apart.
  it("allows anything during tunnel setup", () => {
    const connection = entry({ phase: "setup", host: "validator.nymtech.net" });

    classifyConnection(connection, new Map());

    expect(connection.reason).toMatch(/tunnel setup/);
  });

  it("allows a declared direct flow and says why", () => {
    const connection = entry({ host: "relayer.testnet.zama.cloud" });

    classifyConnection(connection, new Map([["relayer.testnet.zama.cloud", "the Zama SDK has no fetch hook"]]));

    expect(connection.reason).toBe("the Zama SDK has no fetch hook");
  });

  it("allows loopback, which no network observer can see", () => {
    const connection = entry({ loopback: true });

    classifyConnection(connection, new Map());

    expect(connection.reason).toMatch(/loopback/);
  });

  // Deny by default, not a host match. The tunnel resolves names inside the mixnet, so anything
  // that resolved a routed host locally and connected to the result has already leaked who asked.
  it("calls an undeclared host a bypass", () => {
    const connection = entry({ host: "gate.example.com" });

    classifyConnection(connection, new Map([["relayer.testnet.zama.cloud", "declared"]]));

    expect(connection.reason).toBe(undefined);
  });

  it("calls a connection straight to an address a bypass, since it has no host to match", () => {
    const connection = entry({ address: "203.0.0.0/16" });

    classifyConnection(connection, new Map([["gate.example.com", "declared"]]));

    expect(connection.reason).toBe(undefined);
  });

  it("does not reclassify a connection it has already explained", () => {
    const connection = entry({ phase: "app", host: "gate.example.com", reason: "already explained" });

    classifyConnection(connection, new Map());

    expect(connection.reason).toBe("already explained");
  });
});

describe("watching a run", () => {
  it("records a real connection and keeps only a truncated address", async () => {
    const server = createServer((_request, response) => response.end("ok"));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const detector = track(createBypassDetector());
    detector.enterAppPhase();
    await fetch(`http://127.0.0.1:${port}/`);

    const connections = detector.connections();
    expect(connections.length).toBeGreaterThanOrEqual(1);
    const last = connections[connections.length - 1];
    expect(last?.phase).toBe("app");
    // Loopback: recorded, explained, and not a bypass.
    expect(last?.reason).toMatch(/loopback/);
    expect(last?.address).toBe("127.0.0.0/16");
    expect(detector.check().pass).toBe(true);
  });

  it("counts connections by phase", async () => {
    const server = createServer((_request, response) => response.end("ok"));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const detector = track(createBypassDetector());
    await fetch(`http://127.0.0.1:${port}/`);
    detector.enterAppPhase();
    await fetch(`http://127.0.0.1:${port}/`);

    const check = detector.check();
    expect(check.counts.setup).toBeGreaterThanOrEqual(1);
    expect(check.counts.app).toBeGreaterThanOrEqual(1);
  });

  it("stops watching when told to", async () => {
    const server = createServer((_request, response) => response.end("ok"));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const detector = createBypassDetector();
    detector.stop();
    await fetch(`http://127.0.0.1:${port}/`);

    expect(detector.connections().length).toBe(0);
  });
});
