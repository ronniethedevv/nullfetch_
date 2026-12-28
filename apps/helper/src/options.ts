import { isRoutable } from "@nullfetch/nym/src/routable.ts";
import deployments from "../../../deployments.json" with { type: "json" };
import { readAmount } from "./limits.ts";
import type { Limits } from "./limits.ts";

export interface HelperSettings {
  port: number;
  /** The seller's gate, when it was given. Otherwise the chain is asked. */
  gate: string | undefined;
  limits: Limits;
  /** How everything this sends goes out: from this machine's own address, or through the Nym mixnet. */
  route: "direct" | "nym";
  /** For a connection that cannot carry all of the filler Nym's client sends. */
  slowLink: boolean;
  rpcUrl: string;
  chainId: 97;
  vault: `0x${string}`;
}

/** Something the person who started this can put right. */
export class UsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const DEFAULT_PORT = 8402;
const DEFAULT_RPC_URL = "https://bsc-testnet-rpc.publicnode.com";

export const USAGE = `nullfetch helper

Signs the calls other programs on this machine make, so they can use a NullFetch API by changing
only its address.

  --port <n>         where to listen on this machine (default ${DEFAULT_PORT})
  --gate <origin>    the seller's address, to skip looking it up on chain
  --max-call <n>     the most one call may cost, in cUSDC, such as 0.01
  --max-day <n>      the most a day may cost, counted from when this starts
  --route nym        send everything through the Nym mixnet, so that the seller and the RPC endpoint do
                     not see this machine's address. Slower. Without it, everything goes directly
  --slow-link        with --route nym, on a connection where it does not get through: sends less filler,
                     which makes it easier for someone watching your line to see when you make a call

A call over a limit is not sent. The price is the one the seller gives at /nf/info.

The session string is asked for when this starts, or read from NULLFETCH_SESSION or stdin. It is
never taken as an argument: a command line is world-readable in /proc.
BNB_SMART_CHAIN_TESTNET_RPC_URL changes which RPC endpoint is asked.`;

export function parseSettings(argv: readonly string[], env: Record<string, string | undefined>): HelperSettings {
  let port = DEFAULT_PORT;
  let gate: string | undefined;
  let route: HelperSettings["route"] = "direct";
  let slowLink = false;
  const limits: Limits = {};
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--slow-link") {
      slowLink = true;
      continue;
    }
    const value = argv[(index += 1)];
    if (name === "--port" && value !== undefined && /^\d{1,5}$/.test(value) && Number(value) <= 65_535) {
      port = Number(value);
    } else if (name === "--gate" && value !== undefined) {
      gate = value;
    } else if (name === "--route" && (value === "nym" || value === "direct")) {
      route = value;
    } else if (name === "--max-call" && readAmount(value) !== undefined) {
      limits.perCall = readAmount(value);
    } else if (name === "--max-day" && readAmount(value) !== undefined) {
      limits.perDay = readAmount(value);
    } else {
      throw new UsageError(`${wrongOption(name)}\n\n${USAGE}`);
    }
  }
  if (gate !== undefined && (limits.perCall ?? limits.perDay) !== undefined) {
    throw new UsageError("A limit needs the session's price, which is on chain. Leave out --gate.");
  }
  if (slowLink && route === "direct") throw new UsageError("--slow-link is only for --route nym.");
  const rpcUrl = env.BNB_SMART_CHAIN_TESTNET_RPC_URL?.trim() || DEFAULT_RPC_URL;
  // Not quoted: it can hold a key.
  if (route === "nym" && !isRoutable(rpcUrl)) {
    throw new UsageError("With --route nym, BNB_SMART_CHAIN_TESTNET_RPC_URL has to be an https address on port 443.");
  }
  return {
    port,
    gate,
    limits,
    route,
    slowLink,
    rpcUrl,
    chainId: 97,
    vault: deployments["97"].vault as `0x${string}`,
  };
}

const NEEDS: Partial<Record<string, string>> = {
  "--port": "a number up to 65535",
  "--gate": "the seller's address",
  "--route": "nym or direct",
  "--max-call": "an amount in cUSDC, such as 0.01",
  "--max-day": "an amount in cUSDC, such as 0.01",
};

/** Says which option was wrong. One this does not know is not quoted, because it may be the session string. */
function wrongOption(name: string | undefined): string {
  const needs = name === undefined ? undefined : NEEDS[name];
  return needs === undefined ? "One of those options is not one this takes." : `${name} needs ${needs}.`;
}
