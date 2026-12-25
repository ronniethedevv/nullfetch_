import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createChainSettler } from "../src/chain-settler.ts";
import { createZamaDecryptor } from "../src/decrypt.ts";
import { loadDeployment } from "../src/deployment.ts";
import { GateStartupError } from "../src/errors.ts";
import { startPolling } from "../src/poll.ts";
import type { Gate } from "../src/gate.ts";
import { VAULT } from "./helpers.ts";

async function withFile(contents: string): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), "nf-deploy-")), "deployments.json");
  await writeFile(path, contents, "utf8");
  return path;
}

describe("the deployment file", () => {
  it("gives the vault and the block to start reading from", async () => {
    const app = "https://app.example.com";
    const path = await withFile(JSON.stringify({ "97": { vault: VAULT, block: 143_700_000, token: VAULT, app } }));

    expect(await loadDeployment(path, 97)).toEqual({
      vault: VAULT,
      deploymentBlock: 143_700_000n,
      token: VAULT,
      app,
    });
  });

  it("accepts the block as a string, which is how a large one survives JSON", async () => {
    const path = await withFile(JSON.stringify({ "97": { vault: VAULT, deploymentBlock: "143700000" } }));

    expect((await loadDeployment(path, 97)).deploymentBlock).toBe(143_700_000n);
  });

  // Each of these is a startup failure rather than a default, because a gate that defaults the
  // vault to zero finds no sessions and looks like an outage with no cause.
  const faults: ReadonlyArray<[string, string, RegExp]> = [
    ["a missing chain", JSON.stringify({ "56": { vault: VAULT, block: 1 } }), /no entry for chain 97/],
    ["a missing vault", JSON.stringify({ "97": { block: 1 } }), /no vault address/],
    ["a zero vault", JSON.stringify({ "97": { vault: `0x${"0".repeat(40)}`, block: 1 } }), /is zero/],
    ["a missing block", JSON.stringify({ "97": { vault: VAULT } }), /no deployment block/],
    ["a zero block", JSON.stringify({ "97": { vault: VAULT, block: 0 } }), /must be positive/],
    ["a file that is not JSON", "{", /not valid JSON/],
    ["a file that is not an object", "[]", /keyed by chain id/],
  ];

  for (const [name, contents, message] of faults) {
    it(`refuses to start on ${name}`, async () => {
      await expect(loadDeployment(await withFile(contents), 97)).rejects.toThrow(message);
    });
  }

  // The repo's own file until the deploy lands: the keys are there and the vault is null. That is
  // the case this check exists for, so it is pinned against the real shape and not only a fixture.
  it("refuses to start on the repo's pre-deploy file, where vault is null", async () => {
    const path = await withFile(
      JSON.stringify({
        "97": {
          name: "bnb_smart_chain_testnet",
          vault: null,
          deploymentBlock: null,
          token: "0xbD875FBC6048461f703691793049Da082CeF9e78",
        },
      }),
    );

    await expect(loadDeployment(path, 97)).rejects.toThrow(/no vault address/);
  });

  it("refuses to start when the file is missing", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "nf-deploy-")), "absent.json");
    await expect(loadDeployment(path, 97)).rejects.toThrow(GateStartupError);
  });
});

describe("the transport secret", () => {
  // Without it the transport private key sits in the clear in a headless process, which is what a
  // gate is. The SDK's own documentation asks for at least 32 bytes.
  it("must be long enough, or the decryptor refuses to build", () => {
    const clients = { publicClient: {} as never, walletClient: {} as never, vault: VAULT };

    expect(() => createZamaDecryptor({ ...clients, transportKeyPairDerivationSecret: "short" })).toThrow(
      /at least 64 characters/,
    );
    expect(() => createZamaDecryptor({ ...clients, transportKeyPairDerivationSecret: new Uint8Array(16) })).toThrow(
      /at least 32 bytes/,
    );
  });
});

describe("the chain settler", () => {
  const SECRET = "a".repeat(64);

  it("refuses to build without an account to send from", () => {
    expect(() =>
      createChainSettler({
        publicClient: {} as never,
        walletClient: {} as never,
        vault: VAULT,
        transportKeyPairDerivationSecret: SECRET,
      }),
    ).toThrow(GateStartupError);
  });

  // MAX_BATCH is read from the contract rather than copied into this package, so raising or
  // lowering the constant cannot leave the gate submitting batches the chain refuses. A test that
  // asserted the number 12 would pass whether or not the gate ever asked.
  it("reads the batch limit from the contract instead of carrying its own copy", async () => {
    const readContract = vi.fn(async () => 7n);
    const settler = createChainSettler({
      publicClient: { readContract } as never,
      walletClient: { account: { address: VAULT } } as never,
      vault: VAULT,
      transportKeyPairDerivationSecret: SECRET,
    });

    expect(await settler.maxBatch()).toBe(7);
    expect(readContract.mock.calls.length).toBe(1);
    const [call] = readContract.mock.calls as unknown as [[{ address: string; functionName: string }]];
    expect(call[0].functionName).toBe("MAX_BATCH");
    expect(call[0].address).toBe(VAULT);
  });
});

describe("the poll loop", () => {
  function fakeGate(
    refresh: () => Promise<void>,
    persist: () => Promise<void> = async () => {},
    chain: Gate["chain"] = () => ({ secondsBehind: 0, takingCalls: true }),
  ): Gate {
    return {
      refresh,
      persist,
      chain,
      assertChainInView: async () => {},
      price: () => undefined,
      forward: async () => {
        throw new Error("not used");
      },
      handle: async () => {
        throw new Error("not used");
      },
      session: () => undefined,
      snapshot: () => [],
      terms: {} as Gate["terms"],
      ledger: {} as Gate["ledger"],
      nonces: {} as Gate["nonces"],
    };
  }

  it("keeps polling after one fails, because an RPC blip is not a reason to stop noticing revokes", async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const gate = fakeGate(async () => {
      calls += 1;
      if (calls === 1) throw new Error("rpc hiccup");
    });

    const stop = startPolling(gate, { intervalMs: 1, onError: (error) => errors.push(error) });
    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(3), { timeout: 1_000 });
    stop();

    expect(errors.length).toBe(1);
  });

  // The two used to share one try, so an RPC outage stopped the state file being written for the
  // whole outage rather than just the refresh. A restart during one then lost every call served
  // since the last good poll, which is usage the seller can never bill for again.
  it("still writes the state file when the refresh fails, because the two fail for different reasons", async () => {
    let persists = 0;
    const gate = fakeGate(
      async () => {
        throw new Error("rpc hiccup");
      },
      async () => {
        persists += 1;
      },
    );

    const stop = startPolling(gate, { intervalMs: 1, persist: true, onError: () => {} });
    await vi.waitFor(() => expect(persists).toBeGreaterThanOrEqual(2), { timeout: 1_000 });
    stop();
  });

  // A stuck endpoint answers every poll, so without this a seller whose gate refuses everything reads nothing.
  it("says once that calls have stopped, and once that they are taken again", async () => {
    let takingCalls = true;
    let polls = 0;
    const said: boolean[] = [];
    const gate = fakeGate(
      async () => void (polls += 1),
      undefined,
      () => ({ secondsBehind: takingCalls ? 1 : 61, takingCalls }),
    );
    const pollsPass = async (): Promise<void> => {
      const from = polls;
      await vi.waitFor(() => expect(polls).toBeGreaterThanOrEqual(from + 3), { timeout: 1_000 });
    };

    const stop = startPolling(gate, { intervalMs: 1, onTakingCalls: (taking) => said.push(taking) });
    await pollsPass();
    expect(said).toEqual([]);
    takingCalls = false;
    await pollsPass();
    takingCalls = true;
    await pollsPass();
    stop();

    expect(said).toEqual([false, true]);
  });

  it("stops when told to", async () => {
    let calls = 0;
    const stop = startPolling(
      fakeGate(async () => {
        calls += 1;
      }),
      { intervalMs: 1 },
    );

    await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(2), { timeout: 1_000 });
    stop();
    const atStop = calls;
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(calls).toBe(atStop);
  });
});
