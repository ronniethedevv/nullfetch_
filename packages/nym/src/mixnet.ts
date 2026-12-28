import type { DirectConnection } from "./detect.ts";
import { NymError, isNymError } from "./errors.ts";
import { createNymFetch } from "./fetch.ts";
import type { RoutedFlow } from "./fetch.ts";
import { createNodeDriver } from "./node-driver.ts";
import type { NodeDriver } from "./node-driver.ts";
import { assertRoutable } from "./routable.ts";
import { openRoute } from "./route.ts";
import { SLOW_LINK, createTunnel } from "./tunnel.ts";
import type { MixDriver, Tunnel } from "./tunnel.ts";

/** How long a request waits for the tunnel. Many agents give up on a tool after a minute, so they hear before that. */
const READY_MS = 40_000;
/** How long one waits for its answer. */
const ANSWER_MS = 45_000;
/**
 * How long the tunnel stays up with nothing to do.
 *
 * Nym's client sends filler for as long as it is up, about a megabit a second, so that nobody watching the line can tell
 * when there is something to say. Left up all day in a program that waits for an agent, that is ten gigabytes.
 */
const IDLE_MS = 10 * 60_000;
/** After this many requests in a row that got nothing back, from anywhere, the tunnel is taken to be dead. */
const SILENCES = 2;
/** How long after an answer from a seller the way there is taken to be open. */
const OPEN_MS = 60_000;

export interface MixnetOptions {
  /** A host to look up before a tunnel is used, to find an exit that sends nothing back. One that will be needed. */
  checkHost: string;
  /** See `SLOW_LINK`. For the person at the machine to choose. */
  slowLink?: boolean;
  onFlow?: (flow: RoutedFlow) => void;
  /** Defaults to Nym's client in a thread. Told what to call when the client ends by itself. */
  driver?: (onStopped: () => void) => MixDriver & Partial<Pick<NodeDriver, "connections">>;
  readyMs?: number;
  idleMs?: number;
}

export interface Mixnet {
  /** A `fetch` that goes through the mixnet or not at all. The first use builds the tunnel. */
  fetch: typeof globalThis.fetch;
  /** Gets a free answer from a seller, unless there has just been one. For before anything paid is sent there. */
  open(origin: string): Promise<void>;
  /** Shuts the tunnel. The next request builds another. */
  close(): void;
  /** For a report on the tunnel in use: how long it took, and what Nym's client reached directly to build it. */
  inspect(): Promise<{ setupMs?: number; connections: DirectConnection[] }>;
}

interface Built {
  tunnel: Tunnel;
  send: typeof globalThis.fetch;
  connections(): Promise<DirectConnection[]>;
}

/**
 * The mixnet for a program that runs for hours: a tunnel when one is needed, and a new one when that dies.
 *
 * It never falls back to a direct connection. While there is no tunnel nothing is sent.
 */
export function openMixnet(options: MixnetOptions): Mixnet {
  const readyMs = options.readyMs ?? READY_MS;
  const idleMs = options.idleMs ?? IDLE_MS;
  const answered = new Map<string, number>();
  let current: Built | undefined;
  let running = 0;
  let silences = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;

  function build(): Built {
    const driver = (options.driver ?? createNodeDriver)(() => {
      if (current === built) close();
    });
    const tunnel = createTunnel({
      driver,
      checkHost: options.checkHost,
      ...(options.slowLink === true ? { setup: SLOW_LINK } : {}),
    });
    const send = createNymFetch(tunnel, {
      timeoutMs: ANSWER_MS,
      ...(options.onFlow === undefined ? {} : { onFlow: options.onFlow }),
    });
    const built = { tunnel, send, connections: async () => (await driver.connections?.()) ?? [] };
    return built;
  }

  function close(): void {
    clearTimeout(idle);
    const closed = current;
    current = undefined;
    silences = 0;
    answered.clear();
    // Best effort: whatever it says, nothing is sent through it again.
    closed?.tunnel.disconnect().catch(() => {});
  }

  const routed = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { origin } = assertRoutable(typeof input === "object" && "url" in input ? input.url : input);
    clearTimeout(idle);
    running += 1;
    const { tunnel, send } = (current ??= build());
    try {
      await inTime(tunnel.ready(), readyMs);
      const response = await send(input, init);
      silences = 0;
      answered.set(origin, Date.now());
      return response;
    } catch (error) {
      if (isNymError(error, "tunnel_not_ready") && /timed out/.test(error.message)) {
        silences += 1;
        if (silences >= SILENCES && current?.tunnel === tunnel) close();
      }
      throw error;
    } finally {
      running -= 1;
      if (running === 0 && current !== undefined) {
        clearTimeout(idle);
        idle = setTimeout(close, idleMs);
        idle.unref();
      }
    }
  };
  const fetch = routed as typeof globalThis.fetch;

  return {
    fetch,
    async open(origin) {
      if (Date.now() - (answered.get(origin) ?? 0) > OPEN_MS) await openRoute(fetch, origin);
    },
    close,
    async inspect() {
      const setupMs = current?.tunnel.setupMs();
      return { ...(setupMs === undefined ? {} : { setupMs }), connections: (await current?.connections()) ?? [] };
    },
  };
}

/** Building goes on when the wait is over, so the next request finds it further along. */
async function inTime(ready: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new NymError(
            "still_connecting",
            "The connection through the Nym mixnet is still being made, which can take a minute or two. Nothing was sent. Try again in a few seconds.",
          ),
        ),
      ms,
    );
  });
  try {
    await Promise.race([ready, late]);
  } finally {
    clearTimeout(timer);
  }
}
