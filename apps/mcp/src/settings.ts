import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readAmount } from "@nullfetch/helper/src/limits.ts";
import type { Limits } from "@nullfetch/helper/src/limits.ts";
import { isRoutable } from "@nullfetch/nym/src/routable.ts";
import { getAddress, isAddress } from "viem";
import type { Address } from "viem";
import deployments from "../../../deployments.json" with { type: "json" };

export interface Settings {
  /** Where the agent's keys are kept, and the running total of what each approval has cost. */
  home: string;
  /** The buyers' web app, with no slash on the end. */
  app: string;
  /** The only wallet whose approvals count. Otherwise, whichever approved a key first. */
  wallet: Address | undefined;
  /** What may be spent from this machine, whatever was approved. */
  limits: Limits;
  /** Call sellers on this machine too. */
  allowLocal: boolean;
  /** How everything this sends goes out: from this machine's own address, or through the Nym mixnet. */
  route: "direct" | "nym";
  /** For a connection that cannot carry all of the filler Nym's client sends. */
  slowLink: boolean;
  rpcUrl: string;
  chainId: 97;
  vault: Address;
}

/** Something the person who set this up can put right. */
export class UsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const DEPLOYMENT = deployments["97"];
const DEFAULT_RPC_URL = "https://bsc-testnet-rpc.publicnode.com";

export const USAGE = `nullfetch-mcp

An MCP server that runs on this machine and lets an agent pay for APIs through NullFetch. It makes
its own keys. Nothing has to be pasted into it.

  --home <folder>     where the keys and the running totals are kept (default ~/.nullfetch). Two
                      agents with a folder each have a budget each
  --wallet <0x...>    the only wallet whose approvals count
  --app <url>         the web app to approve on (default ${DEPLOYMENT.app})
  --max-call <n>      the most one call may cost, in cUSDC, such as 0.01
  --max-day <n>       the most a day may cost, over all the approvals in the folder
  --allow-local       also call sellers on this machine, for trying things out
  --route nym         send everything through the Nym mixnet, so that sellers and the RPC endpoint do
                      not see this machine's address. Slower. Without it, everything goes directly
  --slow-link         with --route nym, on a connection where it does not get through: sends less filler,
                      which makes it easier for someone watching your line to see when you make a call

BNB_SMART_CHAIN_TESTNET_RPC_URL changes which RPC endpoint is asked.`;

export function parseSettings(argv: readonly string[], env: Record<string, string | undefined>): Settings {
  const settings: Settings = {
    home: join(homedir(), ".nullfetch"),
    app: DEPLOYMENT.app,
    wallet: undefined,
    limits: {},
    allowLocal: false,
    route: "direct",
    slowLink: false,
    rpcUrl: env.BNB_SMART_CHAIN_TESTNET_RPC_URL?.trim() || DEFAULT_RPC_URL,
    chainId: 97,
    vault: DEPLOYMENT.vault as Address,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--allow-local") {
      settings.allowLocal = true;
      continue;
    }
    if (name === "--slow-link") {
      settings.slowLink = true;
      continue;
    }
    const value = argv[(index += 1)] ?? "";
    if (name === "--home" && value !== "") settings.home = resolve(value);
    else if (name === "--wallet" && isAddress(value)) settings.wallet = getAddress(value);
    else if (name === "--app" && /^https?:/.test(value) && URL.canParse(value))
      settings.app = value.replace(/\/+$/, "");
    else if (name === "--route" && (value === "nym" || value === "direct")) settings.route = value;
    else if (name === "--max-call" && readAmount(value) !== undefined) settings.limits.perCall = readAmount(value);
    else if (name === "--max-day" && readAmount(value) !== undefined) settings.limits.perDay = readAmount(value);
    else throw new UsageError(`${wrongOption(name)}\n\n${USAGE}`);
  }
  const problem = routeProblem(settings);
  if (problem !== undefined) throw new UsageError(problem);
  return settings;
}

/** What could not go through the mixnet. Said at the start, because later it would only look like a fault. */
function routeProblem({ route, slowLink, allowLocal, app, rpcUrl }: Settings): string | undefined {
  if (route === "direct") return slowLink ? "--slow-link is only for --route nym." : undefined;
  if (allowLocal) return "A seller on this machine cannot be reached through the mixnet. Leave out one of the two.";
  // Not quoted: it can hold a key.
  if (!isRoutable(rpcUrl)) {
    return "With --route nym, BNB_SMART_CHAIN_TESTNET_RPC_URL has to be an https address on port 443.";
  }
  return isRoutable(app) ? undefined : "With --route nym, --app has to be an https address on port 443.";
}

const NEEDS: Partial<Record<string, string>> = {
  "--home": "a folder",
  "--wallet": "a whole address, 0x and 40 characters",
  "--app": "a web address",
  "--route": "nym or direct",
  "--max-call": "an amount in cUSDC, such as 0.01",
  "--max-day": "an amount in cUSDC, such as 0.01",
};

/** Says which option was wrong. One this does not know is not quoted, because it may be a secret in the wrong place. */
function wrongOption(name: string | undefined): string {
  const needs = name === undefined ? undefined : NEEDS[name];
  return needs === undefined ? "One of those options is not one this takes." : `${name} needs ${needs}.`;
}
