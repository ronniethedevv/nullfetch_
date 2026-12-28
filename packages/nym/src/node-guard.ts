import { Socket } from "node:net";
import { NymError } from "./errors.ts";

export interface DirectGuard {
  /** The hosts something tried to reach directly and was refused. */
  refused(): string[];
  remove(): void;
}

/**
 * Refuses every direct connection this program tries to make, but for ones to the machine it runs on.
 *
 * The other half of the detector, which can only say afterwards that a connection was made. This one stops it, before
 * the name is even looked up. It is possible because Nym's client has a thread of its own (see `node-driver.ts`): the
 * connections that build the tunnel are not made here, so there is nothing to let through. In the thread of Nym's client
 * this does nothing, and there is no code of ours there that opens a connection.
 *
 * It covers what goes through `node:net`, which is everything in Node that speaks TCP or TLS, `fetch` included.
 */
export function refuseDirectConnections(): DirectGuard {
  const refused: string[] = [];
  const connect = Socket.prototype.connect;

  function guarded(this: Socket, ...args: unknown[]): Socket {
    const host = hostOf(args);
    if (host === undefined || isThisMachine(host)) return Reflect.apply(connect, this, args) as Socket;
    refused.push(host);
    // As a connection that failed, which every caller already deals with, and like one of those not before this returns:
    // `tls.connect` still has work to do on the socket after it.
    const error = new NymError(
      "bypass_detected",
      "A direct connection was refused, because this only sends through the mixnet.",
    );
    process.nextTick(() => this.destroy(error));
    return this;
  }

  Socket.prototype.connect = guarded as typeof connect;
  return {
    refused: () => [...refused],
    remove() {
      if (Socket.prototype.connect === guarded) Socket.prototype.connect = connect;
    },
  };
}

/** Undefined for a socket file, which is on this machine. Every form that `Socket.connect` takes. */
function hostOf(args: unknown[]): string | undefined {
  // `net.connect` and `tls.connect` pass on the arguments already sorted, as a list in a list.
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === "object" && first !== null) {
    const { host, path } = first as { host?: string; path?: string };
    return path === undefined || path === null ? (host ?? "localhost") : undefined;
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return undefined;
  return typeof second === "string" ? second : "localhost";
}

function isThisMachine(host: string): boolean {
  return /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(host);
}
