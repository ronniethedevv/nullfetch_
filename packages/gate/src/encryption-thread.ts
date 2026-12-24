import { Worker } from "node:worker_threads";
import type { Address, Hex } from "viem";
import { retryAfterMs } from "./wait.ts";

/** Totals to encrypt, for one contract and one sender. The proof is good for no other pair. */
export interface EncryptionRequest {
  values: readonly bigint[];
  contract: Address;
  sender: Address;
}

export interface EncryptedInput {
  encryptedValues: readonly Hex[];
  inputProof: Hex;
}

export type Encryptor = (request: EncryptionRequest) => Promise<EncryptedInput>;

/** What the thread is started with. It encrypts to a public key, so it needs no key of the seller's. */
export interface EncryptionTask extends EncryptionRequest {
  rpcUrl: string;
  relayerTimeoutMs: number;
}

/** What it sends back. */
export type EncryptionResult = { input: EncryptedInput } | EncryptionFailure;

export interface EncryptionFailure {
  message: string;
  /** In seconds, as on the SDK's own errors. */
  retryAfter?: number;
}

/** An error as the thread sends it: it would lose its class on the way, so the part the retry logic reads is carried. */
export function encryptionFailure(error: unknown): EncryptionFailure {
  const pause = retryAfterMs(error);
  return {
    message: error instanceof Error ? error.message : "The batch could not be encrypted.",
    ...(pause === null ? {} : { retryAfter: pause / 1_000 }),
  };
}

/** A small shared machine is held to a fraction of a processor, and half a minute's work can take it many. */
const THREAD_TIMEOUT_MS = 600_000;

/**
 * Encrypts in a thread of its own, one for each batch.
 *
 * Encrypting takes close to twenty seconds of processor time, and the SDK spends it on the thread that
 * asked. That thread also answers buyers: on one core the gate went silent for twenty-three seconds at
 * every settlement, which is long enough for a host's health check to take it out of service. A thread
 * for each batch, not one kept waiting, so that the memory goes back when it is done.
 */
export function createEncryptionThread(options: {
  rpcUrl: string;
  relayerTimeoutMs?: number;
  timeoutMs?: number;
  /** Stands in for the thread's program in tests. */
  entry?: URL;
}): Encryptor {
  const entry = options.entry ?? new URL("./encryption-worker.ts", import.meta.url);

  return (request) =>
    new Promise((resolve, reject) => {
      const task: EncryptionTask = {
        ...request,
        rpcUrl: options.rpcUrl,
        relayerTimeoutMs: options.relayerTimeoutMs ?? 60_000,
      };
      const { SETTLER_PRIVATE_KEY: _key, TRANSPORT_KEY_DERIVATION_SECRET: _secret, ...env } = process.env;
      const worker = new Worker(entry, { workerData: task, env });

      const timer = setTimeout(
        () => fail(new Error("Encrypting the batch took too long.")),
        options.timeoutMs ?? THREAD_TIMEOUT_MS,
      );
      const finish = (): void => {
        clearTimeout(timer);
        void worker.terminate();
      };
      function fail(error: Error): void {
        finish();
        reject(error);
      }

      worker.once("message", (result: EncryptionResult) => {
        if ("input" in result) {
          finish();
          resolve(result.input);
          return;
        }
        const { message, ...hint } = result;
        fail(Object.assign(new Error(message), hint));
      });
      worker.once("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
      // After a message this finds the promise settled already and changes nothing.
      worker.once("exit", () => fail(new Error("The thread that encrypts the batch stopped without an answer.")));
    });
}
