import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createConfig, custom } from "wagmi";
import { connect } from "wagmi/actions";
import { injected } from "wagmi/connectors";
import { encodeErrorResult } from "viem";
import type { Address, Hex } from "viem";
import { CHAIN } from "../src/config/rpc.ts";
import { createApprovalStore } from "../src/lib/approval.ts";
import type { Opened } from "../src/lib/approval.ts";
import { Refused, describeRefusal, send } from "../src/lib/send.ts";
import type { SendStep } from "../src/lib/send.ts";
import { VAULT_ABI } from "../src/lib/vault.ts";

const ACCOUNT: Address = "0x558dE301eAf2E06f8e3E96723b09d19560A93837";
const VAULT: Address = "0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F";
const HASH: Hex = `0x${"ab".repeat(32)}`;
const REVOKE = { address: VAULT, abi: VAULT_ABI, functionName: "revokeSession", args: [5n] };
const FAST = { secondLookMs: 1, askAgainMs: 1 };

type Answer = (method: string) => unknown;

/** A real wagmi, over a chain and a wallet that say what the test tells them to. */
async function setUp(chain: Answer, wallet: Answer = () => HASH) {
  const asked: string[] = [];
  const provider = {
    on: () => undefined,
    removeListener: () => undefined,
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [ACCOUNT];
      if (method === "eth_chainId") return "0x61";
      if (method === "wallet_requestPermissions") return [];
      asked.push(`wallet ${method}`);
      return wallet(method);
    },
  };
  const config = createConfig({
    chains: [CHAIN],
    multiInjectedProviderDiscovery: false,
    connectors: [injected({ target: () => ({ id: "test", name: "Test", provider: provider as never }) })],
    transports: {
      [CHAIN.id]: custom(
        {
          request: async ({ method }: { method: string }) => {
            asked.push(method);
            return chain(method);
          },
        },
        { retryCount: 0 },
      ),
    },
    pollingInterval: 1,
  });
  await connect(config, { connector: config.connectors[0]! });
  const steps: SendStep[] = [];
  return { config, asked, steps, run: () => send(config, REVOKE, (step) => steps.push(step), FAST) };
}

const receipt = (status: "0x1" | "0x0") => ({
  transactionHash: HASH,
  blockHash: HASH,
  blockNumber: "0x1",
  status,
  logs: [],
  from: ACCOUNT,
  to: VAULT,
  type: "0x2",
});

const works =
  (status: "0x1" | "0x0" = "0x1"): Answer =>
  (method) =>
    method === "eth_getTransactionReceipt" ? receipt(status) : method === "eth_blockNumber" ? "0x1" : "0x";

function refuses(errorName: "AlreadyRevoked" | "KeyInUse", args: readonly unknown[]): never {
  const data = encodeErrorResult({ abi: VAULT_ABI, errorName, args } as Parameters<typeof encodeErrorResult>[0]);
  throw Object.assign(new Error("execution reverted"), { code: 3, data });
}

describe("sending a transaction", () => {
  // wagmi looks for a wallet only where there is a window.
  beforeAll(() => vi.stubGlobal("window", new EventTarget()));
  afterAll(() => vi.unstubAllGlobals());

  it("asks the chain, then the wallet, and is done when it is mined", async () => {
    const { run, steps, asked } = await setUp(works());
    expect((await run()).status).toBe("success");
    expect(steps).toEqual(["checking", "checking", "wallet", "mining"]);
    expect(asked.indexOf("eth_call")).toBeLessThan(asked.indexOf("wallet eth_sendTransaction"));
  });

  it("does not open the wallet for a call the contract would refuse, and says why", async () => {
    const { run, asked } = await setUp((method) => (method === "eth_call" ? refuses("AlreadyRevoked", [5n]) : "0x"));
    await expect(run()).rejects.toThrow(/already revoked.*Nothing was sent/);
    expect(asked.filter((call) => call.startsWith("wallet"))).toEqual([]);
  });

  // One node of a public endpoint can be a block behind the approval it is asked about.
  it("believes a refusal only when it hears it twice", async () => {
    let calls = 0;
    const { run } = await setUp((method) =>
      method === "eth_call" && (calls += 1) === 1 ? refuses("AlreadyRevoked", [5n]) : works()(method),
    );
    expect((await run()).status).toBe("success");
  });

  // Nobody is kept from their money because this page cannot reach the chain. The wallet has its own way there.
  it("goes on to the wallet when the chain cannot be asked", async () => {
    const { run, asked } = await setUp((method) => {
      if (method === "eth_call") throw new Error("no connection");
      return works()(method);
    });
    expect((await run()).status).toBe("success");
    expect(asked).toContain("wallet eth_sendTransaction");
  });

  // wagmi's own hook throws here and keeps the hash, which left Approve greyed out until a reload.
  it("fails when it was mined and refused", async () => {
    const { run } = await setUp(works("0x0"));
    await expect(run()).rejects.toThrow(/mined but refused/);
  });

  it("goes on waiting when the endpoint goes away after the transaction was sent", async () => {
    let down = 3;
    const { run } = await setUp((method) => {
      if (method === "eth_blockNumber" && (down -= 1) > 0) throw new Error("no connection");
      return works()(method);
    });
    expect((await run()).status).toBe("success");
  });

  // Encrypting takes long enough to change accounts in, and a withdrawal would then be the other account's.
  it("sends nothing from an account that was switched to in the meantime", async () => {
    const { config, asked, steps } = await setUp(works());
    const make = async () => {
      config.connectors[0]!.emitter.emit("change", { accounts: [VAULT] });
      return REVOKE;
    };
    await expect(send(config, make, (step) => steps.push(step), FAST)).rejects.toThrow(/switched to another account/);
    expect(steps).not.toContain("wallet");
    expect(asked.filter((call) => call.startsWith("wallet"))).toEqual([]);
  });

  it("passes on a no from the wallet", async () => {
    const { run, steps } = await setUp(works(), () => {
      throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    });
    await expect(run()).rejects.toThrow(/rejected/i);
    expect(steps.at(-1)).toBe("wallet");
  });
});

describe("the contract's reasons", () => {
  it("have words for every refusal a button on these pages can meet", () => {
    const met = [
      ["ApiInactive", "KeyInUse", "TooManySessions", "ZeroAddress"],
      ["AlreadyRevoked", "SessionAlreadyClosed", "StillSettleable", "NotBuyer"],
      ["NothingToWithdraw", "NothingToRefund", "NotApiOwner"],
    ].flat();
    const names = VAULT_ABI.flatMap((entry) => (entry.type === "error" ? [entry.name as string] : []));
    for (const name of met) {
      expect(names).toContain(name);
      expect(describeRefusal(name), name).not.toMatch(/The contract would refuse/);
    }
  });

  it("names one it has no words for", () => {
    expect(describeRefusal("BadExpiry")).toBe("The contract would refuse this (BadExpiry). Nothing was sent.");
    expect(describeRefusal(undefined)).toBe("The contract would refuse this. Nothing was sent.");
  });
});

describe("an approval under way", () => {
  const opened: Opened = { session: "5:0xkey", endpoint: "https://seller.example", toAgent: false };

  function page() {
    const guards = new Set<unknown>();
    return {
      guards,
      window: {
        addEventListener: (_: string, guard: unknown) => void guards.add(guard),
        removeEventListener: (_: string, guard: unknown) => void guards.delete(guard),
      } as unknown as Window,
    };
  }

  it("is kept for its own account until it is put away, whatever is on the screen", async () => {
    const store = createApprovalStore(undefined);
    let heard = 0;
    const leave = store.subscribe(() => (heard += 1));
    let finish = (_: Opened): void => undefined;
    store.start(ACCOUNT, true, (onStep) => {
      onStep("mining", HASH);
      return new Promise((resolve) => (finish = resolve));
    });
    leave();
    expect(store.get(ACCOUNT)).toEqual({ step: "mining", hash: HASH });
    finish(opened);
    await Promise.resolve();
    expect(store.get(ACCOUNT)).toEqual({ step: "open", ...opened });
    expect(store.get(VAULT)).toBeUndefined();
    expect(heard).toBeGreaterThan(0);
    store.clear(ACCOUNT);
    expect(store.get(ACCOUNT)).toBeUndefined();
  });

  it("asks before the tab closes for as long as a key would be lost with it", async () => {
    const { guards, window } = page();
    const store = createApprovalStore(window);
    let step = (_: SendStep): void => undefined;
    let finish = (_: Opened): void => undefined;
    store.start(ACCOUNT, true, (onStep) => {
      step = onStep;
      return new Promise((resolve) => (finish = resolve));
    });
    expect(guards.size).toBe(0);
    step("wallet");
    expect(guards.size).toBe(1);
    finish(opened);
    await Promise.resolve();
    expect(guards.size).toBe(1);
    store.clear(ACCOUNT);
    expect(guards.size).toBe(0);
  });

  it("does not ask when the app holds its own key, or when it came to nothing", async () => {
    const { guards, window } = page();
    const store = createApprovalStore(window);
    store.start(ACCOUNT, false, async (onStep) => {
      onStep("mining", HASH);
      return { ...opened, session: "" };
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(guards.size).toBe(0);

    store.start(ACCOUNT, true, async (onStep) => {
      onStep("wallet");
      onStep("mining", HASH);
      throw new Refused("no");
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(store.get(ACCOUNT)).toMatchObject({ step: "failed", hash: HASH, error: { message: "no" } });
    expect(guards.size).toBe(0);
  });
});
