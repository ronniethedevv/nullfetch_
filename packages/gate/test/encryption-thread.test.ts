import { RelayerRequestFailedError } from "@zama-fhe/sdk";
import { describe, expect, it } from "vitest";
import { createEncryptionThread, encryptionFailure } from "../src/encryption-thread.ts";
import { retryAfterMs } from "../src/wait.ts";

const REQUEST = {
  values: [7n],
  contract: "0x0000000000000000000000000000000000000001",
  sender: "0x0000000000000000000000000000000000000002",
} as const;

/** A thread whose program is this. The real one needs the relayer. */
function threadRunning(program: string, timeoutMs?: number) {
  const source = `import { parentPort, workerData } from "node:worker_threads"; ${program}`;
  return createEncryptionThread({
    rpcUrl: "http://127.0.0.1:1",
    entry: new URL(`data:text/javascript,${encodeURIComponent(source)}`),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

describe("the thread that encrypts a batch", () => {
  it("leaves this one free to answer buyers", async () => {
    const encrypt = threadRunning(`
      const until = Date.now() + 600;
      while (Date.now() < until);
      parentPort.postMessage({ input: { encryptedValues: ["0x01"], inputProof: "0x02" } });
    `);
    let last = Date.now();
    let longest = 0;
    const beat = setInterval(() => {
      longest = Math.max(longest, Date.now() - last);
      last = Date.now();
    }, 10);

    const input = await encrypt(REQUEST);
    clearInterval(beat);

    expect(input).toEqual({ encryptedValues: ["0x01"], inputProof: "0x02" });
    expect(longest).toBeLessThan(400);
  });

  it("is told what to encrypt and is not given the seller's key", async () => {
    process.env.SETTLER_PRIVATE_KEY = "not for the thread";
    try {
      const encrypt = threadRunning(`
        const { values, contract, sender } = workerData;
        const key = process.env.SETTLER_PRIVATE_KEY;
        parentPort.postMessage({ input: { encryptedValues: [String(values[0]), contract, sender], inputProof: String(key) } });
      `);

      expect(await encrypt(REQUEST)).toEqual({
        encryptedValues: ["7", REQUEST.contract, REQUEST.sender],
        inputProof: "undefined",
      });
    } finally {
      delete process.env.SETTLER_PRIVATE_KEY;
    }
  });

  it("passes on why it failed, and how long the relayer asked to be left alone", async () => {
    // As the thread would send it, from the error the SDK throws.
    const sent = encryptionFailure(new RelayerRequestFailedError("Too many requests", 429, { retryAfter: 30 }));
    const encrypt = threadRunning(`parentPort.postMessage(${JSON.stringify(sent)});`);

    const error: unknown = await encrypt(REQUEST).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ message: "Too many requests" });
    expect(retryAfterMs(error)).toBe(30_000);
  });

  it.each([
    ["breaks", `throw new Error("out of memory");`, /out of memory/],
    ["ends without an answer", `process.exit(0);`, /stopped without an answer/],
    ["never ends", `setInterval(() => undefined, 1000);`, /took too long/],
  ])("fails when it %s, so the batch is tried again", async (_, program, message) => {
    await expect(threadRunning(program, 1_500)(REQUEST)).rejects.toThrow(message);
  });
});
