import type { Address } from "viem";
import deployments from "../../../../deployments.json" with { type: "json" };

/**
 * Where the contracts are, read from the repository's `deployments.json`.
 *
 * The file is the deploy script's output and is the one place addresses come from: nothing here
 * is written by hand, so the app cannot drift from what was actually deployed.
 */
export interface Deployment {
  chainId: number;
  name: string;
  vault: Address;
  token: Address;
  underlying?: Address;
  explorer: string;
  /** A seller that is running, and the listing it serves. */
  demoSeller?: { apiId: number; origin: string };
}

export type DeploymentState =
  | { status: "ready"; deployment: Deployment }
  /** The chain has an entry but no vault yet: deployed later, not an error in the app. */
  | { status: "not_deployed"; chainId: number; explorer?: string }
  | { status: "unknown_chain"; chainId: number };

/**
 * Reads one chain's entry.
 *
 * A missing vault is `not_deployed`, not a crash and not a zero address: before the first testnet deploy the file
 * really does carry `"vault": null`, and a screen that said "0x0000…0000" would look deployed.
 */
export function readDeployment(chainId: number, source: unknown = deployments): DeploymentState {
  if (typeof source !== "object" || source === null) return { status: "unknown_chain", chainId };
  const entry = (source as Record<string, unknown>)[chainId.toString(10)];
  if (typeof entry !== "object" || entry === null) return { status: "unknown_chain", chainId };

  const record = entry as Record<string, unknown>;
  const explorer = typeof record.explorer === "string" ? record.explorer : undefined;
  const vault = record.vault;
  const token = record.token;

  if (!isAddress(vault) || !isAddress(token)) {
    return explorer === undefined ? { status: "not_deployed", chainId } : { status: "not_deployed", chainId, explorer };
  }

  const deployment: Deployment = {
    chainId,
    name: typeof record.name === "string" ? record.name : `chain ${chainId}`,
    vault,
    token,
    explorer: explorer ?? "",
  };
  if (isAddress(record.underlying)) deployment.underlying = record.underlying;
  const demoSeller = readDemoSeller(record.demoSeller);
  if (demoSeller !== undefined) deployment.demoSeller = demoSeller;
  return { status: "ready", deployment };
}

function readDemoSeller(value: unknown): Deployment["demoSeller"] {
  if (typeof value !== "object" || value === null) return undefined;
  const { apiId, origin } = value as Record<string, unknown>;
  if (typeof apiId !== "number" || typeof origin !== "string") return undefined;
  return { apiId, origin };
}

function isAddress(value: unknown): value is Address {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}
