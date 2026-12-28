import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { askHidden } from "../src/ask.ts";
import { DEFAULT_PORT, UsageError, parseSettings } from "../src/options.ts";
import { checkSeller, findSeller } from "../src/seller.ts";
import type { SessionOnChain, VaultReader } from "../src/seller.ts";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const SESSION = `7:${KEY}`;
const NOW = 1_700_000_000;

describe("settings", () => {
  it("need nothing at all", () => {
    const settings = parseSettings([], {});
    expect(settings.port).toBe(DEFAULT_PORT);
    expect(settings.gate).toBeUndefined();
    expect(settings.vault).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(settings.rpcUrl).toMatch(/^https:/);
  });

  it("can name another port, seller or RPC endpoint", () => {
    const settings = parseSettings(["--port", "9000", "--gate", "https://api.example.com"], {
      BNB_SMART_CHAIN_TESTNET_RPC_URL: " https://rpc.example.com ",
    });
    expect(settings).toMatchObject({ port: 9000, gate: "https://api.example.com", rpcUrl: "https://rpc.example.com" });
  });

  it("can limit what a call and a day may cost, in cUSDC", () => {
    expect(parseSettings([], {}).limits).toEqual({});
    expect(parseSettings(["--max-call", "0.01", "--max-day", "2"], {}).limits).toEqual({
      perCall: 10_000n,
      perDay: 2_000_000n,
    });
    expect(() => parseSettings(["--max-day", "lots"], {})).toThrow(UsageError);
    // With the seller's address given, nothing here reads the session's price.
    expect(() => parseSettings(["--max-day", "2", "--gate", "https://api.example.com"], {})).toThrow(
      /Leave out --gate/,
    );
  });

  it("go directly unless told to use the mixnet, and then only where the chain can be read through it", () => {
    const parse = (argv: string[], rpc = "") => parseSettings(argv, { BNB_SMART_CHAIN_TESTNET_RPC_URL: rpc });
    expect(parse([])).toMatchObject({ route: "direct", slowLink: false });
    expect(parse(["--slow-link", "--route", "nym", "--port", "9000"])).toMatchObject({
      route: "nym",
      slowLink: true,
      port: 9000,
    });
    expect(() => parse(["--route", "tor"])).toThrow(/^--route needs nym or direct\./);
    expect(() => parse(["--slow-link"])).toThrow(/only for --route nym/);
    expect(() => parse(["--route", "nym"], "http://rpc.example.com/secret")).toThrow(/_RPC_URL has to be an https/);
    expect(() => parse(["--route", "nym"], "http://rpc.example.com/secret")).not.toThrow(/secret/);
  });

  it("say which one is wrong", () => {
    expect(() => parseSettings(["--port", "70000"], {})).toThrow(/^--port needs a number up to 65535\./);
    expect(() => parseSettings(["--max-call", "1,5"], {})).toThrow(/^--max-call needs an amount in cUSDC/);
    expect(() => parseSettings(["--gates", "x"], {})).toThrow(/^One of those options is not one this takes\./);
  });

  // A command line is readable by every process on the machine, and ends up in shell history.
  it("do not include the session, and the error does not repeat it", () => {
    for (const argv of [[SESSION], ["--session", SESSION], [`--session=${SESSION}`], ["--port", "70000"], ["--port"]]) {
      try {
        parseSettings(argv, {});
        expect.unreachable("that should have been refused");
      } catch (error) {
        expect(error).toBeInstanceOf(UsageError);
        expect((error as Error).message).not.toContain(KEY.slice(2, 12));
      }
    }
  });
});

describe("finding the seller", () => {
  function vault(session: Partial<SessionOnChain> = {}, endpoint = "https://api.example.com/rpc"): VaultReader {
    const open = {
      apiId: 3n,
      sessionKey: privateKeyToAccount(KEY).address,
      pricePerCall: 1_000n,
      expiresAt: BigInt(NOW + 60),
      revokedAt: 0n,
      closed: false,
    };
    return {
      session: async (id) => {
        expect(id).toBe(7n);
        return { ...open, ...session };
      },
      listing: async (id) => {
        expect(id).toBe(3n);
        return { name: "Weather", endpoint };
      },
    };
  }
  const find = (reader: VaultReader) => findSeller(SESSION, reader, () => NOW);

  it("takes the address from the listing the session was opened for", async () => {
    expect(await find(vault())).toEqual({
      name: "Weather",
      origin: "https://api.example.com",
      apiId: 3n,
      pricePerCall: 1_000n,
    });
  });

  it("stops when the site says another listing is its own, and only then", async () => {
    const ours = { chainId: 97, vault: "0x1111111111111111111111111111111111111111", apiId: 3n } as const;
    const check = (answer: () => Response) =>
      checkSeller("https://api.example.com", ours, (async () => answer()) as typeof fetch);

    await expect(check(() => Response.json({ listing: { ...ours, apiId: "3" } }))).resolves.toBeUndefined();
    await expect(check(() => new Response("asleep", { status: 503 }))).resolves.toBeUndefined();
    for (const theirs of [
      { ...ours, apiId: "4" },
      { ...ours, chainId: 56, apiId: "3" },
    ]) {
      await expect(check(() => Response.json({ listing: theirs }))).rejects.toThrow(/listing 3, .* not its own/);
    }
  });

  it("says why a session cannot be used, before anything is sent", async () => {
    await expect(find(vault({ sessionKey: "0x3333333333333333333333333333333333333333" }))).rejects.toThrow(
      /not the key/,
    );
    await expect(find(vault({ closed: true }))).rejects.toThrow(/is closed/);
    await expect(find(vault({ revokedAt: 5n }))).rejects.toThrow(/revoked/);
    await expect(find(vault({ expiresAt: BigInt(NOW) }))).rejects.toThrow(/expired/);
    await expect(find(vault({}, "ask me"))).rejects.toThrow(/no address/);
  });

  it("does not repeat an RPC error, which quotes an address that can hold a key", async () => {
    const down = { ...vault(), session: () => Promise.reject(new Error("POST https://rpc.example.com/v2/secret-key")) };
    await expect(find(down)).rejects.toThrow(/could not be read from the vault/);
    await expect(find(down)).rejects.not.toThrow(/secret-key/);
  });
});

describe("asking for the session", () => {
  function terminal() {
    const modes: boolean[] = [];
    const shown: string[] = [];
    const input = Object.assign(new EventEmitter(), {
      setRawMode: (raw: boolean) => void modes.push(raw),
      resume: () => {},
      pause: () => {},
    });
    const answer = askHidden("Session: ", input as never, { write: (text) => shown.push(text) });
    return { modes, shown, input, answer };
  }

  it("takes what is pasted and never shows it", async () => {
    const { input, shown, modes, answer } = terminal();
    input.emit("data", Buffer.from(SESSION.slice(0, 9)));
    input.emit("data", Buffer.from(`${SESSION.slice(9)}x\u007f\r`));

    expect(await answer).toBe(SESSION);
    expect(shown.join("")).toBe("Session: \n");
    expect(modes).toEqual([true, false]);
  });

  it("can be stopped, and gives the terminal back", async () => {
    const { input, modes, answer } = terminal();
    input.emit("data", Buffer.from("\u0003"));

    await expect(answer).rejects.toThrow(UsageError);
    expect(modes).toEqual([true, false]);
  });
});

describe("the program itself", () => {
  function run(argv: string[], env: Record<string, string> = {}) {
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const child = spawn(process.execPath, [cli, ...argv], {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
    return { child, output: () => output, ended };
  }

  it("starts, says which address to use, and never prints the key", async () => {
    const helper = run(["--port", "18402", "--gate", "http://127.0.0.1:9"], { NULLFETCH_SESSION: SESSION });

    await expect.poll(helper.output, { timeout: 10_000 }).toContain("http://127.0.0.1:18402/nf/info");
    expect((await fetch("http://127.0.0.1:18402/v1/a")).status).toBe(502);
    helper.child.kill();
    await helper.ended;

    expect(helper.output()).toContain("Signing for session 7");
    expect(helper.output()).toContain("---  unclear  GET /v1/a  (may have been charged)\n");
    expect(helper.output()).not.toContain(KEY.slice(2, 12));
  });

  // A listing can name any address, this program's own included, and each call would go round for ever.
  it("will not sign for itself", async () => {
    const helper = run(["--port", "18403", "--gate", "http://localhost:18403"], { NULLFETCH_SESSION: SESSION });
    expect(await helper.ended).toBe(1);
    expect(helper.output()).toMatch(/where this would listen/);
  });

  it("will not send for a seller that the mixnet cannot reach", async () => {
    const helper = run(["--route", "nym", "--gate", "http://127.0.0.1:9"], { NULLFETCH_SESSION: SESSION });
    expect(await helper.ended).toBe(1);
    expect(helper.output()).toMatch(/HTTPS on port 443/);
    expect(helper.output()).not.toContain("Signing for session");
  });

  it("says what is wrong rather than printing a stack", async () => {
    const helper = run([], {});
    expect(await helper.ended).toBe(1);
    expect(helper.output().trim()).toBe("There is no session string. Set NULLFETCH_SESSION or pipe it in.");
  });
});
