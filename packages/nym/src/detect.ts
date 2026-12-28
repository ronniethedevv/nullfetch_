import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { Socket } from "node:net";

/**
 * Which part of the run a connection happened in.
 *
 * Setup reaches the nym-api and an entry gateway directly, by design: that is how the tunnel is
 * built. Those hosts change from run to run, so they cannot be matched by name; the phase is what
 * separates them from anything the application itself opens.
 */
export type Phase = "setup" | "app";

/** A direct connection the app is allowed to make, and why. Anything else is a bypass. */
export interface DeclaredFlow {
  host: string;
  reason: string;
}

export interface DirectConnection {
  /** The hostname, when a DNS lookup happened. A connection straight to an IP has none. */
  host?: string;
  /** Truncated. A report carries no full address, not even a destination's. */
  address?: string;
  port?: number;
  phase: Phase;
  /** Set when the connection was declared or is loopback. Absent means it is a bypass. */
  reason?: string;
}

export interface BypassCheck {
  pass: boolean;
  /** Connections in the app phase with no declared reason, which is what fails a run. */
  bypasses: DirectConnection[];
  /** How many direct connections were seen in each phase. */
  counts: { setup: number; app: number };
}

export interface BypassDetector {
  /** Call once the tunnel is up: from here on, an undeclared direct connection is a bypass. */
  enterAppPhase(): void;
  connections(): DirectConnection[];
  check(): BypassCheck;
  stop(): void;
}

const CHANNEL = "net.client.socket";

/**
 * Watches every outbound TCP connection this process makes.
 *
 * Deny by default, not a host match. Matching on the routed host's name would miss a connection
 * made straight to an IP address, which is the shape a leak actually takes: the tunnel resolves
 * names inside the mixnet, so anything that resolves a routed host locally and connects to the
 * result has already leaked who is asking.
 *
 * It finds a bypass and does not stop one. Where Nym's client runs in the program itself that is all
 * there is, because its own connections cannot be told from anyone else's. Where it has a thread to
 * itself, `refuseDirectConnections` stops them.
 */
export function createBypassDetector(options: { declaredDirect?: DeclaredFlow[] } = {}): BypassDetector {
  const declared = new Map((options.declaredDirect ?? []).map((flow) => [flow.host.toLowerCase(), flow.reason]));
  /** `loopback` is kept out of the public shape: it is how an entry was classified, not a finding. */
  const seen: Array<DirectConnection & { loopback?: boolean }> = [];
  let phase: Phase = "setup";

  const onSocket = (message: unknown): void => {
    const socket = (message as { socket?: Socket }).socket;
    if (socket === undefined) return;

    const entry: DirectConnection & { loopback?: boolean } = { phase };
    seen.push(entry);

    socket.once("lookup", (_error: Error | null, address: string, _family: unknown, host: string) => {
      entry.host = host;
      record(entry, address);
      classifyConnection(entry, declared);
    });
    socket.once("connect", () => {
      record(entry, socket.remoteAddress);
      if (socket.remotePort !== undefined) entry.port = socket.remotePort;
      classifyConnection(entry, declared);
    });
  };

  subscribe(CHANNEL, onSocket);

  return {
    enterAppPhase() {
      phase = "app";
    },
    connections: () => seen.map(publicShape),
    check() {
      const bypasses = seen.filter((entry) => entry.phase === "app" && entry.reason === undefined);
      return {
        pass: bypasses.length === 0,
        bypasses: bypasses.map(publicShape),
        counts: {
          setup: seen.filter((entry) => entry.phase === "setup").length,
          app: seen.filter((entry) => entry.phase === "app").length,
        },
      };
    },
    stop() {
      unsubscribe(CHANNEL, onSocket);
    },
  };
}

function publicShape(entry: DirectConnection & { loopback?: boolean }): DirectConnection {
  const { loopback: _loopback, ...rest } = entry;
  return rest;
}

/** The full address is read here and kept only in truncated form. */
function record(entry: DirectConnection & { loopback?: boolean }, address: string | undefined): void {
  if (address === undefined || address.length === 0) return;
  entry.loopback = isLoopback(address);
  if (entry.address === undefined) {
    const short = truncate(address);
    if (short !== undefined) entry.address = short;
  }
}

/**
 * Decides whether one connection is a bypass, and exported so the decision can be tested without
 * opening sockets to the outside world, which a test suite must never need.
 */
export function classifyConnection(
  entry: DirectConnection & { loopback?: boolean },
  declared: ReadonlyMap<string, string>,
): void {
  if (entry.reason !== undefined) return;
  if (entry.phase === "setup") {
    entry.reason = "tunnel setup reaches the nym-api and an entry gateway directly";
    return;
  }
  if (entry.host !== undefined) {
    const reason = declared.get(entry.host.toLowerCase());
    if (reason !== undefined) {
      entry.reason = reason;
      return;
    }
  }
  if (entry.loopback === true) {
    entry.reason = "loopback: this machine, which no network observer can see";
  }
}

function isLoopback(address: string): boolean {
  const value = address.toLowerCase().replace("::ffff:", "");
  return value.startsWith("127.") || value === "::1";
}

/** Even a destination address is truncated: a report is uploaded as a workflow artifact. */
function truncate(address: string | undefined): string | undefined {
  if (address === undefined || address.length === 0) return undefined;
  if (address.includes(":")) return `${address.split(":").slice(0, 2).join(":")}::/32`;
  const octets = address.split(".");
  if (octets.length !== 4) return undefined;
  return `${octets[0]}.${octets[1]}.0.0/16`;
}
