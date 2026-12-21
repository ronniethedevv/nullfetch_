/**
 * The agent's command line.
 *
 * The session string never comes from argv. A command line is world-readable in `/proc` on Linux,
 * so a session key passed as an argument is readable by every process on the machine for as long
 * as the agent runs, and it ends up in shell history. It comes from `NULLFETCH_SESSION` or from
 * stdin, and an attempt to pass it as an argument is refused rather than quietly accepted.
 */

export type Route = "nym" | "direct";

export interface AgentOptions {
  route: Route;
  /** The seller's origin, e.g. `https://demo.nullfetch.example`. */
  gate: string;
  /** The gated path on the seller. */
  path: string;
  /** How many calls to attempt. The run stops early when the allowance or the session ends. */
  calls: number;
  /** Where the Routing Report is written. Only in `nym` mode. */
  report?: string;
  /** Milliseconds between calls, so a demo is watchable and a public RPC is not hammered. */
  delayMs: number;
  /** The session string, `<sessionId>:<0xkey>`. Never from argv. */
  session: string;
  chainId: number;
  vault: `0x${string}`;
}

export class UsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const USAGE = `nullfetch agent

  --route nym|direct     nym is the default: paid calls and chain reads go through the mixnet
  --gate <origin>        the seller's origin, e.g. https://demo.nullfetch.example
  --path <path>          the gated path (default /rpc)
  --calls <n>            how many calls to attempt (default 5)
  --delay <ms>           milliseconds between calls (default 1000)
  --report <path>        where to write routing-report.json (nym mode)
  --chain-id <n>         default 97
  --vault <0x...>        the NullFetchVault address

The session string comes from NULLFETCH_SESSION or stdin, never from an argument: a command line
is world-readable in /proc.`;

export function parseOptions(argv: readonly string[], env: Record<string, string | undefined>): AgentOptions {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined || !token.startsWith("--")) continue;
    const name = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      flags.set(name, "true");
      continue;
    }
    flags.set(name, next);
    index += 1;
  }

  if (flags.has("session") || flags.has("session-key") || flags.has("key")) {
    throw new UsageError(
      "The session string cannot be passed as an argument: a command line is world-readable in /proc. Set NULLFETCH_SESSION or pipe it on stdin.",
    );
  }

  const route = flags.get("route") ?? "nym";
  if (route !== "nym" && route !== "direct") throw new UsageError("--route takes nym or direct.");

  const gate = flags.get("gate") ?? env.DEMO_SELLER_URL;
  if (gate === undefined) throw new UsageError("--gate, or DEMO_SELLER_URL, must name the seller's origin.");
  let origin: string;
  try {
    origin = new URL(gate).origin;
  } catch {
    throw new UsageError("--gate must be a URL.");
  }
  if (origin !== gate.replace(/\/$/, "")) {
    throw new UsageError(`--gate must be a bare origin, as the signature carries it: ${origin}`);
  }

  const session = env.NULLFETCH_SESSION;
  if (session === undefined || session.trim().length === 0) {
    throw new UsageError("NULLFETCH_SESSION is not set. Set it, or pipe the session string on stdin.");
  }

  const vault = flags.get("vault") ?? env.NF_VAULT;
  if (vault === undefined || !/^0x[0-9a-fA-F]{40}$/.test(vault)) {
    throw new UsageError("--vault, or NF_VAULT, must be the vault's address.");
  }

  const options: AgentOptions = {
    route,
    gate: origin,
    path: flags.get("path") ?? "/rpc",
    calls: positive(flags.get("calls") ?? "5", "--calls"),
    delayMs: whole(flags.get("delay") ?? "1000", "--delay"),
    session: session.trim(),
    chainId: positive(flags.get("chain-id") ?? env.NF_CHAIN_ID ?? "97", "--chain-id"),
    vault: vault as `0x${string}`,
  };

  const report = flags.get("report");
  if (route === "nym") options.report = report ?? "routing-report.json";
  else if (report !== undefined) {
    // A direct run proves nothing about routing, so it must not produce a file that looks as
    // though it does.
    throw new UsageError("--report is for nym mode: a direct run makes no routing claim.");
  }

  return options;
}

/**
 * The session string from stdin, when it was piped in.
 *
 * Reads only when stdin is not a terminal, so an interactive run is never left hanging on a read
 * that will not finish. The value is returned, not logged, and the caller puts it straight into
 * the environment it passes to `parseOptions`.
 */
export async function readSessionFromStdin(
  stdin: AsyncIterable<unknown> & { isTTY?: boolean },
): Promise<string | undefined> {
  if (stdin.isTTY === true) return undefined;
  let text = "";
  for await (const chunk of stdin) {
    text += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk as Uint8Array);
    if (text.length > 4_096) break;
  }
  const value = text.trim();
  return value.length === 0 ? undefined : value;
}

function positive(raw: string, name: string): number {
  const value = whole(raw, name);
  if (value === 0) throw new UsageError(`${name} must be greater than zero.`);
  return value;
}

function whole(raw: string, name: string): number {
  if (!/^\d+$/.test(raw)) throw new UsageError(`${name} must be a whole number.`);
  return Number.parseInt(raw, 10);
}
