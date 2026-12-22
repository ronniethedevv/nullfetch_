import { describe, expect, it, vi } from "vitest";
import { VAULT } from "./helpers.ts";

// The encryption is stubbed so this file can exercise the part of `send` that comes after it: the
// wait for a receipt. Encrypting for real needs a relayer, and the relayer is not what is under
// test here.
vi.mock("@zama-fhe/sdk", () => ({
  ZamaSDK: class {
    async encrypt(): Promise<{ encryptedValues: string[]; inputProof: string }> {
      return { encryptedValues: ["0x01"], inputProof: "0x02" };
    }
  },
  bscTestnet: {},
}));

const { createChainSettler } = await import("../src/chain-settler.ts");
const { GateStartupError } = await import("../src/errors.ts");

const SECRET = "a".repeat(64);
const BATCH = { apiId: 1n, sessionIds: [1n], cumulative: [5n] };

function settlerWith(status: "success" | "reverted", writeContract = vi.fn(async () => "0xdead")) {
  const waitForTransactionReceipt = vi.fn(async () => ({ status }));
  const settler = createChainSettler({
    publicClient: { waitForTransactionReceipt } as never,
    walletClient: { account: { address: VAULT }, chain: null, writeContract } as never,
    vault: VAULT,
    transportKeyPairDerivationSecret: SECRET,
  });
  return { settler, waitForTransactionReceipt, writeContract };
}

describe("a settlement waits to be mined", () => {
  // `writeContract` resolves on broadcast, and the loop retires the batch's usage the moment `send`
  // returns. So a settlement that reverted, was dropped or was replaced used to clear `unsettled`
  // anyway: `selectBatch` skips a session with nothing unsettled, so no later batch ever picked
  // those sessions up again, and the buyer's refund at close handed back money the seller had
  // earned. Throwing leaves the usage for the next batch, which is safe because a settlement
  // carries a cumulative total rather than a delta, so a resend charges the difference.
  it("fails when the transaction reverted, so the usage stays unsettled", async () => {
    const { settler, waitForTransactionReceipt } = settlerWith("reverted");
    await expect(settler.send(BATCH)).rejects.toThrow(GateStartupError);
    expect(waitForTransactionReceipt.mock.calls.length).toBe(1);
  });

  it("returns the hash once the transaction is mined", async () => {
    const { settler, waitForTransactionReceipt } = settlerWith("success");
    expect(await settler.send(BATCH)).toBe("0xdead");
    expect(waitForTransactionReceipt.mock.calls.length).toBe(1);
  });

  // The wait has to come after the send, not instead of it.
  it("broadcasts before it waits", async () => {
    const order: string[] = [];
    const writeContract = vi.fn(async () => {
      order.push("sent");
      return "0xdead";
    });
    const { settler, waitForTransactionReceipt } = settlerWith("success", writeContract);
    waitForTransactionReceipt.mockImplementation(async () => {
      order.push("waited");
      return { status: "success" as const };
    });
    await settler.send(BATCH);
    expect(order).toEqual(["sent", "waited"]);
  });
});
