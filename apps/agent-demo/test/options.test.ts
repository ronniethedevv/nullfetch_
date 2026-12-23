import { describe, expect, it } from "vitest";
import { readSessionFromStdin } from "@nullfetch/client";
import { UsageError, parseOptions } from "../src/options.ts";

const SESSION = "7:0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const VAULT = "0x1111111111111111111111111111111111111111";

function env(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return { NULLFETCH_SESSION: SESSION, NF_VAULT: VAULT, ...overrides };
}

describe("the command line", () => {
  it("routes through the mixnet unless told otherwise", () => {
    const options = parseOptions(["--gate", "https://demo.example.com"], env());

    expect(options.route).toBe("nym");
    expect(options.report).toBe("routing-report.json");
    expect(options.calls).toBe(5);
    expect(options.path).toBe("/rpc");
  });

  // A command line is world-readable in /proc, so a key passed as an argument is readable by every
  // process on the machine and lands in shell history.
  it("refuses a session string passed as an argument", () => {
    for (const flag of ["--session", "--session-key", "--key"]) {
      expect(() => parseOptions(["--gate", "https://demo.example.com", flag, SESSION], env())).toThrow(
        /world-readable/,
      );
    }
  });

  it("needs a session in the environment", () => {
    expect(() => parseOptions(["--gate", "https://demo.example.com"], env({ NULLFETCH_SESSION: undefined }))).toThrow(
      /NULLFETCH_SESSION/,
    );
  });

  it("needs a bare origin, as the signature carries it", () => {
    expect(() => parseOptions(["--gate", "https://demo.example.com/rpc"], env())).toThrow(/bare origin/);
    expect(() => parseOptions(["--gate", "demo.example.com"], env())).toThrow(/must be a URL/);
    expect(parseOptions(["--gate", "https://demo.example.com/"], env()).gate).toBe("https://demo.example.com");
  });

  it("needs the vault address", () => {
    expect(() => parseOptions(["--gate", "https://demo.example.com"], env({ NF_VAULT: undefined }))).toThrow(/vault/);
    expect(() => parseOptions(["--gate", "https://demo.example.com", "--vault", "0x1"], env())).toThrow(/vault/);
  });

  // A direct run proves nothing about routing, so it must not produce a file that looks as though
  // it does.
  it("writes no routing report for a direct run", () => {
    const options = parseOptions(["--gate", "https://demo.example.com", "--route", "direct"], env());

    expect(options.report).toBe(undefined);
    expect(() =>
      parseOptions(["--gate", "https://demo.example.com", "--route", "direct", "--report", "r.json"], env()),
    ).toThrow(/makes no routing claim/);
  });

  it("checks the numbers", () => {
    expect(() => parseOptions(["--gate", "https://demo.example.com", "--calls", "0"], env())).toThrow(
      /greater than zero/,
    );
    expect(() => parseOptions(["--gate", "https://demo.example.com", "--calls", "many"], env())).toThrow(
      /whole number/,
    );
    expect(parseOptions(["--gate", "https://demo.example.com", "--delay", "0"], env()).delayMs).toBe(0);
  });

  it("refuses a route it does not have", () => {
    expect(() => parseOptions(["--gate", "https://demo.example.com", "--route", "tor"], env())).toThrow(
      /nym or direct/,
    );
  });

  it("takes the seller from the environment too", () => {
    const options = parseOptions([], env({ DEMO_SELLER_URL: "https://demo.example.com" }));

    expect(options.gate).toBe("https://demo.example.com");
  });

  it("is a UsageError, so the CLI can print the usage instead of a stack", () => {
    expect(() => parseOptions([], env())).toThrow(UsageError);
  });
});

describe("reading the session from stdin", () => {
  it("takes a piped session string", async () => {
    const piped = await readSessionFromStdin(stream([`${SESSION}\n`]));

    expect(piped).toBe(SESSION);
  });

  // An interactive run must not hang on a read that will never finish.
  it("reads nothing from a terminal", async () => {
    const stdin = stream([SESSION]);
    stdin.isTTY = true;

    expect(await readSessionFromStdin(stdin)).toBe(undefined);
  });

  it("treats empty input as nothing piped", async () => {
    expect(await readSessionFromStdin(stream(["  \n"]))).toBe(undefined);
  });
});

function stream(chunks: string[]): AsyncIterable<unknown> & { isTTY?: boolean } {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}
