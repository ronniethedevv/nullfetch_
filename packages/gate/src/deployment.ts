import { readFile } from "node:fs/promises";
import { isAddress } from "viem";
import type { Address } from "viem";
import { GateStartupError } from "./errors.ts";

export interface Deployment {
  vault: Address;
  /** The block the vault was deployed in, so the gate does not scan the chain from zero. */
  deploymentBlock: bigint;
  token?: Address;
  /** The ordinary token the confidential one wraps. Public payments are made in it. */
  underlying?: Address;
  /** The buyers' web app for this vault. */
  app?: string;
}

/**
 * Reads one network's entry from `deployments.json`.
 *
 * Every failure here is a startup failure. A gate that defaults a missing vault to the zero
 * address finds no sessions, serves nothing and charges nothing, which looks like an outage with
 * no cause: better to refuse to start and say which key was missing.
 */
export async function loadDeployment(path: string, chainId: number): Promise<Deployment> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new GateStartupError(`${path} is missing. The gate needs the vault address and its deployment block.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GateStartupError(`${path} is not valid JSON.`);
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new GateStartupError(`${path} must be an object keyed by chain id.`);
  }

  const entry = (parsed as Record<string, unknown>)[chainId.toString(10)];
  if (typeof entry !== "object" || entry === null) {
    throw new GateStartupError(`${path} has no entry for chain ${chainId}. Deploy first, or pass another chain.`);
  }

  const record = entry as Record<string, unknown>;
  const vault = record.vault;
  if (typeof vault !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(vault)) {
    throw new GateStartupError(`${path} has no vault address for chain ${chainId}.`);
  }
  if (/^0x0{40}$/.test(vault)) {
    throw new GateStartupError(`The vault address for chain ${chainId} is zero, which is not a deployment.`);
  }

  const block = record.block ?? record.deploymentBlock;
  if (typeof block !== "number" && typeof block !== "string") {
    throw new GateStartupError(`${path} has no deployment block for chain ${chainId}.`);
  }
  const deploymentBlock = BigInt(block);
  if (deploymentBlock <= 0n) {
    throw new GateStartupError(`The deployment block for chain ${chainId} must be positive.`);
  }

  const { token, underlying, app } = record;
  return {
    vault: vault as Address,
    deploymentBlock,
    ...(typeof token === "string" && /^0x[0-9a-fA-F]{40}$/.test(token) ? { token: token as Address } : {}),
    ...(typeof underlying === "string" && isAddress(underlying) ? { underlying } : {}),
    ...(typeof app === "string" && URL.canParse(app) ? { app } : {}),
  };
}
