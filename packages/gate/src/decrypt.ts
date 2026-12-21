import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet, node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import type { FheChain } from "@zama-fhe/sdk/node";
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import type { Decryptor } from "./chain.js";
import { GateStartupError } from "./errors.js";

/** Bytes the SDK wants for `transportKeyPairDerivationSecret`, as its own documentation states. */
export const MIN_TRANSPORT_SECRET_BYTES = 32;

export interface ZamaDecryptorOptions {
  publicClient: PublicClient;
  /** The settler's wallet client. It signs the permit, and nothing else here. */
  walletClient: WalletClient;
  /** The only contract the permit names. */
  vault: Address;
  /**
   * At least 32 random bytes, from a CSPRNG or a secrets manager.
   *
   * This encrypts the transport key pair's private half at rest. Without it the key sits in the
   * clear in a headless process, which is what a gate is. The SDK never persists or exposes it.
   */
  transportKeyPairDerivationSecret: string | Uint8Array;
  /** Defaults to BSC testnet, which is where the hackathon deployment lives. */
  chain?: FheChain;
  /** Milliseconds for one relayer round trip. Defaults to 60,000. */
  relayerTimeoutMs?: number;
  /** Permit lifetime in days. One, so a stolen gate state is useful for a day at most. */
  permitTTLDays?: number;
}

/**
 * A decryptor backed by the Zama relayer.
 *
 * The permit names the vault and nothing else. A permit that names no contracts is valid for every
 * contract, so anyone holding it and the transport private key could read everything the settler
 * can until it expires. Naming one contract bounds that to this vault.
 *
 * The settler can read `setAside` and `spent` for its own API's sessions, which is what the
 * "who can decrypt" table grants it. It has no rights over a buyer's balance or another seller's
 * revenue, so a handle outside that set simply fails to decrypt and the gate treats the session as
 * having nothing available.
 */
export function createZamaDecryptor(options: ZamaDecryptorOptions): Decryptor {
  assertSecret(options.transportKeyPairDerivationSecret);

  const chain = options.chain ?? bscTestnet;
  const timeout = options.relayerTimeoutMs ?? 60_000;

  const config = createConfig({
    chains: [chain],
    relayers: { [chain.id]: node({ timeout }) },
    publicClient: options.publicClient,
    walletClient: options.walletClient,
    permitTTL: options.permitTTLDays ?? 1,
  });

  const sdk = new ZamaSDK(config, {
    transportKeyPairDerivationSecret: options.transportKeyPairDerivationSecret,
  });

  let permitted: Promise<void> | undefined;

  return {
    async decrypt(handles) {
      if (handles.length === 0) return new Map();

      // Idempotent: a permit that already covers the vault prompts for nothing. Cleared on
      // failure so a rejected or unverifiable permit is retried rather than cached as done.
      permitted ??= sdk.permits.grantPermit([options.vault]).catch((error: unknown) => {
        permitted = undefined;
        throw error;
      });
      await permitted;

      const values = await sdk.decryption.decryptValues(
        handles.map((handle) => ({ encryptedValue: handle, contractAddress: options.vault })),
        { timeout },
      );

      const decrypted = new Map<Hex, bigint>();
      for (const handle of handles) {
        const value = values[handle];
        // A handle the settler cannot read is left out, never defaulted to zero: zero would read
        // as "nothing spent" and let the gate serve calls the chain will not charge for.
        if (typeof value === "bigint") decrypted.set(handle, value);
      }
      return decrypted;
    },
  };
}

function assertSecret(secret: string | Uint8Array): void {
  const length = typeof secret === "string" ? secret.length : secret.byteLength;
  const minimum = typeof secret === "string" ? MIN_TRANSPORT_SECRET_BYTES * 2 : MIN_TRANSPORT_SECRET_BYTES;
  if (length < minimum) {
    throw new GateStartupError(
      `transportKeyPairDerivationSecret must be at least ${minimum} ${
        typeof secret === "string" ? "characters" : "bytes"
      }. Without it the transport private key sits in the clear in a headless process.`,
    );
  }
}
