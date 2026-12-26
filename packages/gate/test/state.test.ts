import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_STATE, STATE_VERSION, loadState, openStateFile, saveState } from "../src/state.ts";
import type { PersistedState } from "../src/state.ts";
import { VAULT } from "./helpers.ts";

async function statePath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "nf-state-")), "state.json");
}

describe("the state file", () => {
  it("round trips", async () => {
    const path = await statePath();
    await saveState(path, { ...EMPTY_STATE, vault: VAULT, apiId: "3", unsettled: { "7": "1000" } });

    expect(await loadState(path, VAULT, 3n)).toEqual({
      version: STATE_VERSION,
      vault: VAULT,
      apiId: "3",
      reported: {},
      unsettled: { "7": "1000" },
      nonces: [],
    });
  });

  it("starts clean when there is no file", async () => {
    expect(await loadState(await statePath(), VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });

  // A kill during a write. Starting clean loses usage, which costs the seller, but it never
  // charges a buyer for calls that were not served.
  it("starts clean on a truncated file rather than guessing", async () => {
    const path = await statePath();
    await writeFile(path, '{"version":1,"apiId":"3","unse', "utf8");

    expect(await loadState(path, VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });

  it("starts clean on an older version", async () => {
    const path = await statePath();
    await writeFile(path, JSON.stringify({ ...EMPTY_STATE, version: 0, vault: VAULT, apiId: "3" }), "utf8");

    expect(await loadState(path, VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });

  // Listings and sessions count from 1 on every vault, so session 7 of listing 3 is someone else on another one.
  it("starts clean on a file from another listing or another vault", async () => {
    const path = await statePath();
    await saveState(path, { ...EMPTY_STATE, vault: VAULT, apiId: "3", unsettled: { "7": "1000" } });

    const other = "0x00000000000000000000000000000000000000A1";
    expect(await loadState(path, other, 3n)).toEqual({ ...EMPTY_STATE, vault: other, apiId: "3" });
    expect(await loadState(path, VAULT, 4n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "4" });
    expect((await loadState(path, VAULT.toLowerCase(), 3n)).unsettled).toEqual({ "7": "1000" });
  });

  it("starts clean on amounts that are not decimal, which could carry anything", async () => {
    const path = await statePath();
    await writeFile(
      path,
      JSON.stringify({ ...EMPTY_STATE, vault: VAULT, apiId: "3", unsettled: { "7": "0x10" } }),
      "utf8",
    );

    expect(await loadState(path, VAULT, 3n)).toEqual({ ...EMPTY_STATE, vault: VAULT, apiId: "3" });
  });
});

describe("a call charged since the last save", () => {
  const state = (reported: Record<string, string> = {}, unsettled: Record<string, string> = {}): PersistedState => ({
    ...EMPTY_STATE,
    vault: VAULT,
    apiId: "3",
    reported,
    unsettled,
  });
  const load = (path: string) => loadState(path, VAULT, 3n);

  it("is in the file, by its session's new total", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await file.save(() => state({ "7": "1000" }, { "7": "500" }));
    await file.charged(7n, 2_500n);
    await file.charged(8n, 1_000n);
    await file.charged(7n, 3_500n);

    expect(await load(path)).toEqual(state({ "7": "1000" }, { "7": "2500", "8": "1000" }));
  });

  it("can be given back", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await file.save(() => state({}, { "7": "1000" }));
    await file.charged(7n, 2_000n);
    await file.charged(7n, 1_000n);

    expect((await load(path)).unsettled).toEqual({ "7": "1000" });
  });

  it("is not counted twice when the state above it has it as well, settled or not", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await file.save(() => state({ "8": "4000" }, { "7": "2000" }));
    await file.charged(7n, 2_000n);
    await file.charged(8n, 3_000n);

    expect(await load(path)).toMatchObject({ reported: { "8": "4000" }, unsettled: { "7": "2000", "8": "0" } });
  });

  it("is left out when its line was cut short, which would give another amount", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await file.save(() => state());
    await file.charged(7n, 2_000n);
    await appendFile(path, "7 30");

    expect((await load(path)).unsettled).toEqual({ "7": "2000" });
  });

  it("is not taken from under another listing's state", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await file.save(() => state());
    await file.charged(7n, 2_000n);

    expect((await loadState(path, VAULT, 4n)).unsettled).toEqual({});
  });
});

describe("writing the state file", () => {
  // Two saves at once used to share a temporary file. One of the two failed, and what was left could be half of each.
  it("does one thing at a time, however much is asked for at once", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    let total = 0n;
    const nonces = Array.from({ length: 500 }, (_, index) => ({ key: `7:${index}`, expiresAt: 1 }));
    const build = () => ({
      ...EMPTY_STATE,
      vault: VAULT,
      apiId: "3",
      unsettled: { "7": total.toString(10) },
      nonces: nonces.slice(0, Number(total % 500n)),
    });
    const asked: Promise<void>[] = [];
    for (let call = 0; call < 200; call += 1) {
      total += 1_000n;
      asked.push(file.charged(7n, total));
      if (call % 5 === 0) asked.push(file.save(build), file.save(build));
      if (call % 20 === 0) await Promise.all(asked);
    }
    await Promise.all(asked);

    expect((await loadState(path, VAULT, 3n)).unsettled).toEqual({ "7": "200000" });
  });

  it("puts a line added during a save under the new state, not into the file it replaces", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await Promise.all([file.save(() => ({ ...EMPTY_STATE, vault: VAULT, apiId: "3" })), file.charged(7n, 1_000n)]);

    expect((await loadState(path, VAULT, 3n)).unsettled).toEqual({ "7": "1000" });
    expect((await readFile(path, "utf8")).endsWith("}\n7 1000\n")).toBe(true);
  });

  it("goes on after a write that failed", async () => {
    const path = await statePath();
    const file = openStateFile(path);
    await rm(dirname(path), { recursive: true });
    await expect(file.charged(7n, 1_000n)).rejects.toThrow(/ENOENT/);

    await file.save(() => ({ ...EMPTY_STATE, vault: VAULT, apiId: "3" }));
    await file.charged(7n, 2_000n);
    expect((await loadState(path, VAULT, 3n)).unsettled).toEqual({ "7": "2000" });
  });
});
