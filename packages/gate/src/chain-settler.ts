import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet, node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import type { FheChain } from "@zama-fhe/sdk/node";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import type { Encryptor } from "./encryption-thread.ts";
import { GateStartupError } from "./errors.ts";
import type { BatchSender, SettlementBatch } from "./settlement.ts";
import { VAULT_ABI } from "./vault-abi.ts";

export interface ChainSettlerOptions {
  publicClient: PublicClient;
  /** The settler's wallet client. It signs the encrypted input and sends `settle`. */
  walletClient: WalletClient;
  vault: Address;
  /** At least 32 bytes. See the decryptor for why a headless process needs it. */
  transportKeyPairDerivationSecret: string | Uint8Array;
  chain?: FheChain;
  relayerTimeoutMs?: number;
  /**
   * How a batch is encrypted. Without it the SDK does it on this thread, which answers nothing else for
   * many seconds. Anything that also serves requests wants `createEncryptionThread`.
   */
  encrypt?: Encryptor;
}

/**
 * Sends settlement batches on chain.
 *
 * The whole batch is encrypted in one input, which is one relayer round trip for up to
 * `MAX_BATCH` sessions rather than one each. `MAX_BATCH` is read from the contract instead of
 * copied here, so a change to the constant cannot leave the gate submitting batches the chain
 * refuses.
 */
export function createChainSettler(options: ChainSettlerOptions): BatchSender {
  const chain = options.chain ?? bscTestnet;
  const timeout = options.relayerTimeoutMs ?? 60_000;
  const account = options.walletClient.account;
  if (account === undefined) {
    throw new GateStartupError("The settler's wallet client has no account, so it cannot send settle.");
  }

  const config = createConfig({
    chains: [chain],
    relayers: { [chain.id]: node({ timeout }) },
    publicClient: options.publicClient,
    walletClient: options.walletClient,
  });
  const sdk = new ZamaSDK(config, {
    transportKeyPairDerivationSecret: options.transportKeyPairDerivationSecret,
  });

  const encrypt: Encryptor =
    options.encrypt ??
    (({ values, contract, sender }) =>
      sdk.encrypt(
        {
          values: values.map((value) => ({ value, type: "euint64" as const })),
          contractAddress: contract,
          userAddress: sender,
        },
        { timeout },
      ));

  return {
    async maxBatch(): Promise<number> {
      const value = await options.publicClient.readContract({
        address: options.vault,
        abi: VAULT_ABI,
        functionName: "MAX_BATCH",
      });
      return Number(value);
    },

    async send(batch: SettlementBatch): Promise<Hex> {
      assertBatch(batch);

      const { encryptedValues, inputProof } = await encrypt({
        values: batch.cumulative,
        contract: options.vault,
        sender: account.address,
      });

      const hash = await options.walletClient.writeContract({
        address: options.vault,
        abi: VAULT_ABI,
        functionName: "settle",
        args: [batch.apiId, batch.sessionIds, encryptedValues as readonly Hex[], inputProof],
        account,
        chain: options.walletClient.chain ?? null,
      });

      // Wait for the receipt before reporting success. `writeContract` resolves on broadcast, and
      // the caller marks the batch settled the moment this returns, which means a transaction that
      // reverted, was dropped or was replaced used to retire the usage anyway: `unsettled` went to
      // zero, no later batch ever picked those sessions up again, and the buyer's refund at close
      // handed back money the seller had earned.
      //
      // Throwing instead leaves the usage unsettled, so the next batch carries it. Resending is
      // safe because a settlement is a cumulative total rather than a delta: if the first attempt
      // lands after all, the second charges the difference, which is zero.
      const receipt = await options.publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") {
        throw new GateStartupError(`Settlement ${hash} reverted on chain. The usage stays unsettled.`);
      }
      return hash;
    },
  };
}

/**
 * Checks the batch before it costs a relayer round trip and a transaction.
 *
 * The contract requires strictly increasing ids: it uses that both to dedupe and to bound its
 * loop, and a duplicate id with a cached remaining would push `spent` past the set-aside. Failing
 * here names the fault; failing on chain costs gas and says only that the call reverted.
 */
function assertBatch(batch: SettlementBatch): void {
  if (batch.sessionIds.length === 0) {
    throw new GateStartupError("An empty batch is not a settlement.");
  }
  if (batch.sessionIds.length !== batch.cumulative.length) {
    throw new GateStartupError("Every session in a batch needs exactly one cumulative total.");
  }
  for (let index = 1; index < batch.sessionIds.length; index += 1) {
    const previous = batch.sessionIds[index - 1];
    const current = batch.sessionIds[index];
    /* v8 ignore next -- both indexes are inside the array. */
    if (previous === undefined || current === undefined) continue;
    if (current <= previous) {
      throw new GateStartupError("Session ids in a batch must be strictly increasing.");
    }
  }
}

export { assertBatch };
