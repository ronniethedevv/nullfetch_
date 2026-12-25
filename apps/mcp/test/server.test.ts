import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent } from "../src/agent.ts";
import { createServer } from "../src/server.ts";
import { UsageError, parseSettings } from "../src/settings.ts";
import { OWNER, agentWith, sellerFor, stopServers, temporaryHome } from "./helpers.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
/** Nothing listens here, so a test that needed the chain would fail. */
const NO_CHAIN = { BNB_SMART_CHAIN_TESTNET_RPC_URL: "http://127.0.0.1:1" };

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  stopServers();
});

async function connected(agent: Agent): Promise<Client> {
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(agent).connect(theirs);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(mine);
  closing.push(() => client.close());
  return client;
}

describe("the tools", () => {
  it("are the four, and only the paid one is marked as changing anything outside", async () => {
    const client = await connected((await agentWith()).agent);

    const { tools } = await client.listTools();

    expect(tools.map(({ name }) => name).sort()).toEqual(["call", "connect", "list_apis", "status"]);
    expect(tools.filter(({ annotations }) => annotations?.destructiveHint === true).map(({ name }) => name)).toEqual([
      "call",
    ]);
    expect(
      tools
        .filter(({ annotations }) => annotations?.readOnlyHint === true)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(["list_apis", "status"]);
    expect(client.getInstructions()).toMatch(/Never ask for a private key/);
  });

  it("go from nothing to a paid answer", async () => {
    const { agent, vault, approve } = await agentWith();
    const seller = await sellerFor(vault, 1n, (_request, response) => void response.end("hello"));
    const client = await connected(agent);
    const use = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

    const early = await use("call", { api: 1, path: "/hello" });
    expect(early).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Use connect") }] });
    expect(JSON.stringify(await use("connect"))).toMatch(/#\/buyer\?app=0x/);
    await approve(1n);
    await seller.gate.refresh();
    expect(JSON.stringify(await use("status"))).toMatch(/approved until/);

    // Numbers arrive as text from some clients.
    const answer = await use("call", { api: "1", path: "/hello" });

    expect(answer.isError).not.toBe(true);
    expect(answer.content).toMatchObject([{ text: expect.stringContaining("It cost 0.001 cUSDC") }, { text: "hello" }]);
    const proven = await use("call", { api: 1, path: "/hello", receipt: true });
    expect(proven.content).toMatchObject([{ text: expect.stringContaining("The receipt is in ") }, { text: "hello" }]);
  });

  it.each(["../README.md", "../../../README.md", "../../../skills/nullfetch/SKILL.md", "../../web/public/llms.txt"])(
    "have the names %s gives them",
    async (file) => {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      const client = await connected((await agentWith()).agent);
      for (const { name } of (await client.listTools()).tools) expect(text).toContain(`\`${name}\``);
    },
  );

  it("do not repeat an RPC address, which can hold a key", async () => {
    const { agent, vault, approve } = await agentWith();
    await approve(1n);
    vault.sessionsOf = async () => {
      throw new Error("request to https://rpc.example.com/v2/secret-key failed");
    };

    const answer = await (await connected(agent)).callTool({ name: "status", arguments: {} });

    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer)).not.toContain("secret-key");
  });
});

describe("the program", () => {
  it("serves a current client", async () => {
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI, "--home", await temporaryHome()],
        env: { ...NO_CHAIN },
        stderr: "ignore",
      }),
    );
    closing.push(() => client.close());

    const answer = await client.callTool({ name: "status", arguments: {} });

    expect(JSON.stringify(answer.content)).toContain("Nothing is approved now");
  });

  it("serves an older one, writes nothing else to standard output, and stops when it is closed", async () => {
    const program = spawn(process.execPath, [CLI, "--home", await temporaryHome()], {
      env: { ...process.env, ...NO_CHAIN },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let output = "";
    program.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const say = (message: object) => program.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } };
    say({ id: 1, method: "initialize", params });
    say({ method: "notifications/initialized" });
    say({ id: 2, method: "tools/call", params: { name: "connect", arguments: {} } });
    await expect.poll(() => output, { timeout: 10_000 }).toContain('"id":2');
    const exited = new Promise((resolve) => program.once("exit", resolve));
    program.stdin.end();

    expect(await exited).toBe(0);
    const messages = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result: { protocolVersion?: string } });
    expect(messages.map(({ id }) => id)).toEqual([1, 2]);
    expect(messages[0]?.result.protocolVersion).toBe("2025-06-18");
  });
});

describe("settings", () => {
  it("need nothing at all", () => {
    const settings = parseSettings([], {});
    expect(settings).toMatchObject({ allowLocal: false, wallet: undefined, chainId: 97 });
    expect(settings.home).toMatch(/\.nullfetch$/);
    expect(settings.app).toMatch(/^https:/);
    expect(settings.vault).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it("take a folder, a wallet and an app", () => {
    const settings = parseSettings(
      ["--home", "/tmp/one", "--allow-local", "--wallet", OWNER, "--app", "http://127.0.0.1:4173/"],
      {},
    );
    expect(settings).toMatchObject({
      home: "/tmp/one",
      wallet: OWNER,
      app: "http://127.0.0.1:4173",
      allowLocal: true,
    });
  });

  it("say which one is wrong", () => {
    expect(() => parseSettings(["--wallet", "0x12"], {})).toThrow(/^--wallet needs a whole address/);
    expect(() => parseSettings(["--home"], {})).toThrow(/^--home needs a folder\./);
    expect(() => parseSettings(["--walet", "0x12"], {})).toThrow(/^One of those options is not one this takes\./);
  });

  it("take a limit for a call and one for a day, in cUSDC", () => {
    expect(parseSettings([], {}).limits).toEqual({});
    expect(parseSettings(["--max-call", "0.01", "--max-day", "2"], {}).limits).toEqual({
      perCall: 10_000n,
      perDay: 2_000_000n,
    });
    // One that was mistyped is no limit at all, so it must not start.
    for (const argv of [["--max-day", "0"], ["--max-day", "-1"], ["--max-call", "1,5"], ["--max-call"]]) {
      expect(() => parseSettings(argv, {}), argv.join(" ")).toThrow(UsageError);
    }
  });

  it("refuse anything else without quoting it, in case it was a key", () => {
    for (const argv of [
      ["--key", "0xsecret"],
      ["0xsecret"],
      ["--wallet", "0xsecret"],
      ["--home"],
      ["--app", "secret"],
    ]) {
      try {
        parseSettings(argv, {});
        expect.unreachable("that should have been refused");
      } catch (error) {
        expect(error).toBeInstanceOf(UsageError);
        expect((error as Error).message).not.toContain("secret");
      }
    }
  });
});
