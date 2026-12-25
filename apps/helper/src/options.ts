import deployments from "../../../deployments.json" with { type: "json" };
import { readAmount } from "./limits.ts";
import type { Limits } from "./limits.ts";

export interface HelperSettings {
  port: number;
  /** The seller's gate, when it was given. Otherwise the chain is asked. */
  gate: string | undefined;
  limits: Limits;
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

A call over a limit is not sent. The price is the one the seller gives at /nf/info.

The session string is asked for when this starts, or read from NULLFETCH_SESSION or stdin. It is
never taken as an argument: a command line is world-readable in /proc.
BNB_SMART_CHAIN_TESTNET_RPC_URL changes which RPC endpoint is asked.`;

export function parseSettings(argv: readonly string[], env: Record<string, string | undefined>): HelperSettings {
  let port = DEFAULT_PORT;
  let gate: string | undefined;
  const limits: Limits = {};
  for (let index = 0; index < argv.length; index += 2) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (name === "--port" && value !== undefined && /^\d{1,5}$/.test(value) && Number(value) <= 65_535) {
      port = Number(value);
    } else if (name === "--gate" && value !== undefined) {
      gate = value;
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
  const rpcUrl = env.BNB_SMART_CHAIN_TESTNET_RPC_URL?.trim() ?? "";
  return {
    port,
    gate,
    limits,
    rpcUrl: rpcUrl === "" ? DEFAULT_RPC_URL : rpcUrl,
    chainId: 97,
    vault: deployments["97"].vault as `0x${string}`,
  };
}

const NEEDS: Partial<Record<string, string>> = {
  "--port": "a number up to 65535",
  "--gate": "the seller's address",
  "--max-call": "an amount in cUSDC, such as 0.01",
  "--max-day": "an amount in cUSDC, such as 0.01",
};

/** Says which option was wrong. One this does not know is not quoted, because it may be the session string. */
function wrongOption(name: string | undefined): string {
  const needs = name === undefined ? undefined : NEEDS[name];
  return needs === undefined ? "One of those options is not one this takes." : `${name} needs ${needs}.`;
}
