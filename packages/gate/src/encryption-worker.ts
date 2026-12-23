import { parentPort, workerData } from "node:worker_threads";
import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as bscTestnetFhe, node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { createPublicClient, createWalletClient, http } from "viem";
import { bscTestnet } from "viem/chains";
import type { EncryptionResult, EncryptionTask } from "./encryption-thread.ts";

/** The program of the thread that encrypts a batch. See `createEncryptionThread`. */
const { values, contract, sender, rpcUrl, relayerTimeoutMs } = workerData as EncryptionTask;

async function encrypt(): Promise<EncryptionResult> {
  try {
    const transport = http(rpcUrl);
    const sdk = new ZamaSDK(
      createConfig({
        chains: [bscTestnetFhe],
        relayers: { [bscTestnetFhe.id]: node({ timeout: relayerTimeoutMs }) },
        publicClient: createPublicClient({ chain: bscTestnet, transport }),
        // The SDK asks for a wallet. This one is an address and can sign nothing.
        walletClient: createWalletClient({ account: sender, chain: bscTestnet, transport }),
      }),
    );
    const { encryptedValues, inputProof } = await sdk.encrypt(
      {
        values: values.map((value) => ({ value, type: "euint64" as const })),
        contractAddress: contract,
        userAddress: sender,
      },
      { timeout: relayerTimeoutMs },
    );
    return { input: { encryptedValues, inputProof } };
  } catch (error) {
    const { message, retryAfterSeconds } = error as { message?: unknown; retryAfterSeconds?: unknown };
    return {
      message: typeof message === "string" ? message : "The batch could not be encrypted.",
      ...(typeof retryAfterSeconds === "number" ? { retryAfterSeconds } : {}),
    };
  }
}

parentPort?.postMessage(await encrypt());
