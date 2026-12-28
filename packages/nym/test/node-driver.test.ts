import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createNodeDriver } from "../src/node-driver.ts";
import type { NodeDriver } from "../src/node-driver.ts";

/** Turned down by Nym's client before it connects to anything. */
const NO_SUCH_EXIT = { preferredIpr: "nobody" };

const drivers: NodeDriver[] = [];
afterEach(() => {
  for (const driver of drivers.splice(0)) driver.restart();
});
function create(onStopped?: () => void): NodeDriver {
  const driver = createNodeDriver(onStopped);
  drivers.push(driver);
  return driver;
}

// The real client, up to the point where it would open its first connection.
describe("Nym's client in a thread", () => {
  it("sends nothing before it is set up", async () => {
    const driver = create();
    await expect(driver.mixFetch("https://seller.example.com/")).rejects.toThrow(/not running/);
    await expect(driver.lookUp?.("seller.example.com")).rejects.toThrow(/not running/);
  });

  it("passes on what the client says is wrong, and sends nothing without a tunnel", async () => {
    const driver = create();
    await expect(driver.setupMixTunnel(NO_SUCH_EXIT)).rejects.toThrow(/invalid IPR address/);
    await expect(driver.mixFetch("https://seller.example.com/", { method: "POST", body: "x" })).rejects.toThrow(
      /tunnel not connected/,
    );
    expect(await driver.connections()).toEqual([]);
  });

  // The package can be set up once in a program. Here a second time is a new copy.
  it("can be set up again", async () => {
    const driver = create();
    for (let time = 0; time < 2; time += 1) {
      await expect(driver.setupMixTunnel(NO_SUCH_EXIT)).rejects.toThrow(/invalid IPR address/);
    }
  });

  it("tells whoever is waiting when it is stopped, and says so itself only when nobody stopped it", async () => {
    let stopped = 0;
    const driver = create(() => (stopped += 1));
    const setup = driver.setupMixTunnel(NO_SUCH_EXIT);
    driver.restart();
    await expect(setup).rejects.toThrow(/client stopped/);
    expect(stopped).toBe(0);
  });

  it("does not wait for an answer to a request that was given up on", async () => {
    const driver = create();
    await driver.setupMixTunnel(NO_SUCH_EXIT).catch(() => {});
    await expect(
      driver.mixFetch("https://seller.example.com/", { signal: AbortSignal.abort(new Error("given up")) }),
    ).rejects.toThrow(/given up/);
  });

  // In an MCP server standard output is the protocol, and a client that has gone must not leave a program behind.
  it("prints nothing, and does not keep the program open", async () => {
    const source = fileURLToPath(new URL("../src/node-driver.ts", import.meta.url));
    const program = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { createNodeDriver } = await import(${JSON.stringify(source)});
         await createNodeDriver().setupMixTunnel({ preferredIpr: "nobody", debug: true }).catch(() => {});
         process.stdout.write("done");`,
      ],
      { stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 },
    );
    let output = "";
    program.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    expect(await new Promise((resolve) => program.on("close", resolve))).toBe(0);
    expect(output).toBe("done");
  }, 20_000);
});
