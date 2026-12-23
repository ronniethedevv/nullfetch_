import deployments from "../../../deployments.json" with { type: "json" };

export interface HelperSettings {
  port: number;
  /** The seller's gate, when it was given. Otherwise the chain is asked. */
  gate: string | undefined;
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

The session string is asked for when this starts, or read from NULLFETCH_SESSION or stdin. It is
never taken as an argument: a command line is world-readable in /proc.
BNB_SMART_CHAIN_TESTNET_RPC_URL changes which RPC endpoint is asked.`;

export function parseSettings(argv: readonly string[], env: Record<string, string | undefined>): HelperSettings {
  let port = DEFAULT_PORT;
  let gate: string | undefined;
  for (let index = 0; index < argv.length; index += 2) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (name === "--port" && value !== undefined && /^\d{1,5}$/.test(value) && Number(value) <= 65_535) {
      port = Number(value);
    } else if (name === "--gate" && value !== undefined) {
      gate = value;
    } else {
      // Not quoted. What was typed may be the session string.
      throw new UsageError(`That is not something this takes.\n\n${USAGE}`);
    }
  }
  const rpcUrl = env.BNB_SMART_CHAIN_TESTNET_RPC_URL?.trim() ?? "";
  return {
    port,
    gate,
    rpcUrl: rpcUrl === "" ? DEFAULT_RPC_URL : rpcUrl,
    chainId: 97,
    vault: deployments["97"].vault as `0x${string}`,
  };
}
