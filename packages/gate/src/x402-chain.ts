import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { publicActions } from "viem";
import type { Account, Chain, Transport, WalletClient } from "viem";
import type { PaymentProcessor } from "./x402.ts";

/**
 * Checks and collects x402 payments with x402's own code and the seller's own key.
 *
 * No facilitator, which is what x402 calls a service that does this for sellers: it would be one more party that
 * sees every payment, and one more that has to be up.
 */
export function createX402Processor(
  walletClient: WalletClient<Transport, Chain, Account>,
  confirmationTimeoutMs: number,
): PaymentProcessor {
  const client = walletClient.extend(publicActions);
  type TypedData = Parameters<typeof client.verifyTypedData>[0];
  type Write = Parameters<typeof walletClient.writeContract>[0];
  return new ExactEvmScheme(
    toFacilitatorEvmSigner(
      {
        address: walletClient.account.address,
        readContract: (args) => client.readContract(args),
        verifyTypedData: (args) => client.verifyTypedData(args as unknown as TypedData),
        writeContract: (args) => client.writeContract(args as unknown as Write),
        sendTransaction: (args) => client.sendTransaction(args),
        // The caller is waiting, and a block takes under a second. viem looks every four unless told to.
        waitForTransactionReceipt: (args) => client.waitForTransactionReceipt({ ...args, pollingInterval: 500 }),
        getCode: (args) => client.getCode(args),
      },
      { confirmationTimeoutMs },
    ),
  );
}
