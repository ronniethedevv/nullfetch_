import { describe, expect, it, vi } from "vitest";
import { askAgain } from "../src/lib/ask-again.ts";

const refusal = (code: number, message = "no") => Object.assign(new Error(message), { code });
const unauthorized = () => refusal(4100, "The requested account and/or method has not been authorized by the user.");
const permission = { method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] };
const transaction = { method: "eth_sendTransaction", params: [{ to: "0x01" }] };

describe("a wallet that says it never gave its account", () => {
  // MetaMask 13.61.1 on 26 December 2026, after this page had asked it to add BSC testnet.
  it.each(["eth_sendTransaction", "eth_signTypedData_v4", "personal_sign"])(
    "is asked for it once, and then for the same %s again",
    async (method) => {
      let given = false;
      const request = vi.fn(async (args: { method: string }) => {
        if (args.method === "wallet_requestPermissions") return void (given = true);
        if (!given) throw unauthorized();
        return "0xdone";
      });
      const ask = { method, params: ["what"] };
      await expect(askAgain({ request }).request(ask)).resolves.toBe("0xdone");
      expect(request.mock.calls.map(([args]) => args)).toEqual([ask, permission, ask]);
    },
  );

  it("is asked no more than once", async () => {
    const request = vi.fn(async (args: { method: string }) => {
      if (args.method !== "wallet_requestPermissions") throw unauthorized();
    });
    await expect(askAgain({ request }).request(transaction)).rejects.toMatchObject({ code: 4100 });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("is left alone when the person says no, and nothing is sent", async () => {
    const request = vi.fn(async (args: { method: string }) => {
      throw args.method === "wallet_requestPermissions" ? refusal(4001, "User rejected the request.") : unauthorized();
    });
    await expect(askAgain({ request }).request(transaction)).rejects.toMatchObject({ code: 4001 });
    expect(request.mock.calls.map(([args]) => args.method)).toEqual([
      "eth_sendTransaction",
      "wallet_requestPermissions",
    ]);
  });

  it("is not asked for anything after another refusal, or a refusal of something else", async () => {
    for (const [args, code] of [
      [transaction, 4001],
      [{ method: "wallet_addEthereumChain" }, 4100],
    ] as const) {
      const request = vi.fn(async (_: { method: string }) => Promise.reject(refusal(code)));
      await expect(askAgain({ request }).request(args)).rejects.toMatchObject({ code });
      expect(request).toHaveBeenCalledTimes(1);
    }
  });
});

describe("the wallet behind it", () => {
  class Listening {
    #heard: string[] = [];
    isMetaMask = true;
    request = async () => "0x61";
    on(event: string) {
      this.#heard.push(event);
      return this.#heard;
    }
  }

  it("keeps its own listeners and flags, even when it is frozen", async () => {
    const wallet = Object.freeze(new Listening());
    const asked = askAgain(wallet);
    expect(asked.on("accountsChanged")).toEqual(["accountsChanged"]);
    expect(asked.isMetaMask).toBe(true);
    expect("on" in asked && !("off" in asked)).toBe(true);
    await expect(asked.request()).resolves.toBe("0x61");
  });

  it("is the same one each time, so the page does not take it for two", () => {
    const wallet = new Listening();
    expect(askAgain(wallet)).toBe(askAgain(wallet));
    expect(askAgain(wallet)).not.toBe(askAgain(new Listening()));
  });
});
