import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { isMixTunnelModule, makeRestartable } from "../src/config/mixnet-build.ts";

/** The installed package itself, so that an update which moves the lines fails here as well as in the build. */
const entry = join(
  dirname(createRequire(import.meta.url).resolve("@nymproject/mix-tunnel/package.json")),
  "dist/esm/index.js",
);
const installed = readFileSync(entry, "utf8");

describe("the build's change to Nym's package", () => {
  it("applies to the browser file of the installed version and to nothing else", () => {
    expect(isMixTunnelModule(entry)).toBe(true);
    expect(isMixTunnelModule(`${entry}?v=abc123`)).toBe(true);
    expect(isMixTunnelModule(entry.replace("mix-tunnel", "mix-fetch"))).toBe(false);
    expect(isMixTunnelModule(entry.replace("esm/index.js", "node/node.js"))).toBe(false);
    expect(() => makeRestartable(installed)).not.toThrow();
  });

  it("fails the build when the lines it changes are gone or repeated", () => {
    expect(() => makeRestartable("let tunnelPromise;")).toThrow(/has changed/);
    expect(() => makeRestartable(installed.replace("let tunnelPromise;", "var tunnelPromise;"))).toThrow(/has changed/);
    expect(() => makeRestartable(`${installed}\nlet tunnelPromise;`)).toThrow(/has changed/);
  });

  // Runs the package's own code with its 18 MB worker replaced by a small stand-in.
  it("stops the old worker and starts a new one the next time a tunnel is asked for", async () => {
    const start = installed.indexOf("var WorkerFactory =");
    const end = installed.indexOf("\n", start);
    const small = `${installed.slice(0, start)}var WorkerFactory = globalThis.FakeMixWorker;${installed.slice(end)}`;

    const workers: { terminated: boolean }[] = [];
    class FakeMixWorker extends EventTarget {
      terminated = false;
      constructor() {
        super();
        workers.push(this);
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: { kind: "Loaded" } })));
      }
      postMessage(): void {}
      terminate(): void {
        this.terminated = true;
      }
    }
    (globalThis as { FakeMixWorker?: unknown }).FakeMixWorker = FakeMixWorker;
    try {
      const url = `data:text/javascript;base64,${Buffer.from(makeRestartable(small)).toString("base64")}`;
      const module = (await import(/* @vite-ignore */ url)) as {
        getMixTunnel: () => Promise<unknown>;
        restartMixTunnel: () => void;
      };
      // Not awaited as a value: the handle is a proxy that answers to `then` as well.
      void module.getMixTunnel();
      void module.getMixTunnel();
      expect(workers).toHaveLength(1);

      module.restartMixTunnel();
      expect(workers[0]?.terminated).toBe(true);

      void module.getMixTunnel();
      expect(workers).toHaveLength(2);
      expect(workers[1]?.terminated).toBe(false);
    } finally {
      delete (globalThis as { FakeMixWorker?: unknown }).FakeMixWorker;
    }
  });
});
