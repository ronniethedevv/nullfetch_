import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import {
  createChainSessionSource,
  createChainSettler,
  createGate,
  createSettlementLoop,
  createZamaDecryptor,
  loadDeployment,
  startPolling,
  VAULT_ABI,
} from "@nullfetch/gate";
import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { loadConfig } from "./config.ts";
import type { DemoConfig } from "./config.ts";
import { listingOriginError, listingOriginProblem } from "./listing-origin.ts";
import { createDemoRequestHandler } from "./server.ts";

export interface RunningSeller {
  /** The port the server is listening on, which is the configured one unless it was 0. */
  port: number;
  stop(): Promise<void>;
}

/**
 * Starts the demo seller.
 *
 * The order matters. Everything that can fail on bad configuration fails before the socket opens,
 * so a running process is one that is actually metering. Sessions are loaded before the first
 * request is served, because a gate with an empty cache refuses every request as an unknown
 * session, which reads to a buyer as the seller having lost their money.
 */
export async function startSeller(env: NodeJS.ProcessEnv = process.env): Promise<RunningSeller> {
  const config = loadConfig(env);
  const deployment = await loadDeployment(config.deploymentPath, config.chainId);

  const chain = config.chainId === bscTestnet.id ? bscTestnet : unknownChain(config.chainId, config.rpcUrl);
  const transport = http(config.rpcUrl);
  const publicClient = createPublicClient({ chain, transport });
  const account = privateKeyToAccount(config.settlerKey);
  const walletClient = createWalletClient({ account, chain, transport });

  const decryptor = createZamaDecryptor({
    publicClient,
    walletClient,
    vault: deployment.vault,
    transportKeyPairDerivationSecret: config.transportSecret,
  });

  const sessions = await createChainSessionSource({
    client: publicClient,
    vault: deployment.vault,
    apiId: config.apiId,
    deploymentBlock: deployment.deploymentBlock,
    decryptor,
  });

  // The listing is the chain's to define as well, and disagreeing with it about the origin costs
  // every request rather than some usage. Checked here, before anything binds a port, because the
  // failure is otherwise invisible: the seller starts, /healthz passes, and each paid call comes
  // back 401 with a log line saying only that the signature did not verify.
  const api = await publicClient.readContract({
    address: deployment.vault,
    abi: VAULT_ABI,
    functionName: "getApi",
    args: [config.apiId],
  });
  const problem = listingOriginProblem(api.endpoint, config.publicOrigin);
  if (problem !== undefined) throw new Error(listingOriginError(config.apiId, problem));

  // `GRACE` comes off the contract rather than from configuration: the settlement window is the
  // chain's to define, and a seller that disagreed about it would either settle too late or give
  // up on usage the chain would still have taken.
  const graceSeconds = BigInt(
    await publicClient.readContract({ address: deployment.vault, abi: VAULT_ABI, functionName: "GRACE" }),
  );

  await mkdir(dirname(config.statePath), { recursive: true });
  const gate = await createGate({
    chainId: config.chainId,
    vault: deployment.vault,
    apiId: config.apiId,
    publicOrigin: config.publicOrigin,
    upstreamUrl: config.upstreamUrl,
    sessions,
    statePath: config.statePath,
  });

  await gate.refresh();

  const settlement = createSettlementLoop({
    gate,
    sender: createChainSettler({
      publicClient,
      walletClient,
      vault: deployment.vault,
      transportKeyPairDerivationSecret: config.transportSecret,
    }),
    apiId: config.apiId,
    graceSeconds,
    threshold: config.settleThreshold,
    intervalMs: config.settleIntervalMs,
    onError: (error) => report("settlement", error),
    onSettled: (batch, hash) => {
      // Ids and a transaction hash, both already public on chain. No amounts: they are the
      // buyer's, and this line would otherwise publish what the encryption is for.
      process.stdout.write(`settled ${batch.sessionIds.length} session(s) in ${hash}\n`);
    },
  });

  // One loop, which refreshes and writes the restart state together: a state file written from a
  // second timer could record usage against a session the cache had not loaded yet.
  const stopPolling = startPolling(gate, {
    persist: true,
    onError: (error) => report("session refresh", error),
  });

  const server = createServer(
    createDemoRequestHandler({
      gate,
      address:
        config.trustedHeader === undefined
          ? { trustedHops: config.trustedHops }
          : { trustedHops: config.trustedHops, trustedHeader: config.trustedHeader },
      apiId: config.apiId,
      chainId: config.chainId,
    }),
  );

  settlement.start();
  const port = await listen(server, config);

  return {
    port,
    async stop() {
      settlement.stop();
      stopPolling();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      // The last write happens after the socket is closed, so what lands on disk includes every
      // call that was served. Losing it would mean serving some calls twice over a restart.
      await gate.persist();
    },
  };
}

function listen(server: ReturnType<typeof createServer>, config: DemoConfig): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : config.port);
    });
  });
}

function unknownChain(id: number, rpcUrl: string) {
  return defineChain({
    id,
    name: `chain ${id}`,
    nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

/**
 * Errors from the background loops.
 *
 * The message only. An error object from viem or the SDK can carry request bodies, which on the
 * settlement path means encrypted inputs and on the decryption path means a permit.
 */
function report(what: string, error: unknown): void {
  const message = error instanceof Error ? error.message : "unknown error";
  process.stderr.write(`${what} failed: ${message}\n`);
}
