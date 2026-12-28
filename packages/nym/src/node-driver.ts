import { Worker } from "node:worker_threads";
import type { DirectConnection } from "./detect.ts";
import type { Answered, Order } from "./node-worker.ts";
import type { MixDriver } from "./tunnel.ts";

export interface NodeDriver extends MixDriver {
  restart(): void;
  /** What Nym's client connected to directly, which is how a tunnel is built. */
  connections(): Promise<DirectConnection[]>;
}

/** Beside this file, which is one built file or a source file. */
const WORKER = new URL(import.meta.url.endsWith(".ts") ? "./node-worker.ts" : "./node-worker.js", import.meta.url);

/**
 * Nym's client in a thread, for a program that stays open.
 *
 * The package's own Node build runs in the program itself, where a tunnel that has died cannot be replaced and a crash
 * in the client ends the program. Here both cost one thread.
 *
 * @param onStopped  Called when the thread ends by itself. Whatever was waiting on it has been told.
 */
export function createNodeDriver(onStopped: () => void = () => {}): NodeDriver {
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let worker: Worker | undefined;
  let asked = 0;

  function stop(): void {
    const stopped = worker;
    worker = undefined;
    for (const { reject } of waiting.values()) reject(new Error("Nym's client stopped"));
    waiting.clear();
    void stopped?.terminate();
  }

  function start(): void {
    stop();
    // Nothing of this program's: not its environment, which can hold a session key, and not its options.
    const started = new Worker(WORKER, { env: {}, execArgv: [] });
    const ended = (): void => {
      if (worker !== started) return;
      stop();
      onStopped();
    };
    started.on("error", ended);
    started.on("exit", ended);
    started.on("message", ({ id, value, error }: { id: number; value?: unknown; error?: string }) => {
      const caller = waiting.get(id);
      waiting.delete(id);
      if (waiting.size === 0) started.unref();
      if (error === undefined) caller?.resolve(value);
      else caller?.reject(new Error(error));
    });
    // Its own timers run for hours. It keeps the program open only while something waits for it.
    started.unref();
    worker = started;
  }

  function ask(order: Order): Promise<unknown> {
    const id = (asked += 1);
    return new Promise((resolve, reject) => {
      if (worker === undefined) return reject(new Error("Nym's client is not running"));
      waiting.set(id, { resolve, reject });
      worker.ref();
      worker.postMessage({ id, order });
    });
  }

  return {
    async setupMixTunnel(options) {
      start();
      await ask({ do: "setup", options });
    },
    async mixFetch(input, init) {
      const request = new Request(input, init);
      const { url, method, redirect, signal } = request;
      const body = request.body === null ? undefined : new Uint8Array(await request.arrayBuffer());
      signal.throwIfAborted();
      const sent = { method, redirect, headers: Object.fromEntries(request.headers), ...(body && { body }) };
      const answered = ask({ do: "fetch", url, init: sent }) as Promise<Answered>;
      // As with the package's own: once it has gone into the tunnel it cannot be called back, only not waited for.
      const { status, statusText, headers, body: answer } = await unlessAborted(answered, signal);
      return new Response(answer ?? null, { status, statusText, headers });
    },
    lookUp: (hostname) => ask({ do: "lookUp", hostname }),
    connections: async () => (await ask({ do: "connections" })) as DirectConnection[],
    disconnectMixTunnel: async () => stop(),
    restart: stop,
  };
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
