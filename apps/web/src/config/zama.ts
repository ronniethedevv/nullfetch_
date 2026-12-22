import { createConfig as createZamaConfig } from "@zama-fhe/react-sdk/wagmi";
import { bscTestnet as bscTestnetFhe } from "@zama-fhe/sdk/chains";
import type { FheChain } from "@zama-fhe/sdk/chains";
import { web } from "@zama-fhe/sdk/web";
import { RPC_URL, wagmiConfig } from "./wagmi.ts";

/**
 * The FHE chain record, taken from the installed SDK.
 *
 * Every protocol address on it (ACL, KMS verifier, input verifier, the wrappers registry) comes
 * from the package rather than from anything written here, which is the only way to be sure they
 * match the protocol version this SDK speaks. Only `network` is overridden, to the endpoint the
 * rest of the app reads from.
 */
export const FHE_CHAIN = { ...bscTestnetFhe, network: RPC_URL } as const satisfies FheChain;

/**
 * One wallet signature unlocks the buyer's own numbers for a day.
 *
 * The SDK's default is 30 days. The buyer dashboard says "24 hours", so the config has to say the
 * same: copy that promises less than the software does is a lie the user cannot check.
 */
export const PERMIT_TTL_DAYS = 1;

export const zamaConfig = createZamaConfig({
  chains: [FHE_CHAIN],
  wagmiConfig,
  relayers: { [FHE_CHAIN.id]: web() },
  permitTTL: PERMIT_TTL_DAYS,
  // The key pair's own default is 30 days, nine times longer than the permit it serves. The key
  // alone cannot decrypt once the permit expires, so this is tidying rather than a hole, but a
  // decryption key sitting in IndexedDB for 29 days past the window the UI promises is free to
  // avoid.
  transportKeyPairTTL: PERMIT_TTL_DAYS * 24 * 60 * 60,
  // Stated rather than inherited. The SDK's default is to wipe the previous account's key pair,
  // permits and decrypt cache when the wallet account changes, and that default is the whole
  // reason no value decrypted for one account is ever shown for another. A default that load
  // bearing should not be left implicit where an SDK bump could flip it.
  clearCredentialsOnWalletChange: true,
});
