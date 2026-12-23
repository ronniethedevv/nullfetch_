import { describe, expect, it } from "vitest";
import { dropOldIdentities, newClientId } from "../src/identity.ts";

const NOW = Date.UTC(2026, 11, 23);
const HOUR = 60 * 60 * 1000;

function storage(names: string[]): { factory: IDBFactory; deleted: string[] } {
  const deleted: string[] = [];
  const factory = {
    databases: async () => names.map((name) => ({ name, version: 2 })),
    deleteDatabase: (name: string) => void deleted.push(name),
  } as unknown as IDBFactory;
  return { factory, deleted };
}

describe("the client's stored identity", () => {
  it("deletes the library's fixed one and our own old ones", async () => {
    const old = `wasm-client-storage-${newClientId(NOW - 25 * HOUR)}`;
    const { factory, deleted } = storage(["wasm-client-storage-smolmix-wasm", old]);
    await dropOldIdentities(factory, NOW);
    expect(deleted).toEqual(["wasm-client-storage-smolmix-wasm", old]);
  });

  it("leaves one another tab may be using, and everything that is not ours", async () => {
    const recent = `wasm-client-storage-${newClientId(NOW - HOUR)}`;
    const { factory, deleted } = storage([recent, "wasm-client-storage-somebody-else", "zama-keys", "nullfetch-1-a"]);
    await dropOldIdentities(factory, NOW);
    expect(deleted).toEqual([]);
  });

  it("does not stop a connection when storage is missing or refuses", async () => {
    await dropOldIdentities(undefined, NOW);
    await dropOldIdentities({} as IDBFactory, NOW);
    const refusing = { databases: () => Promise.reject(new Error("private window")) } as unknown as IDBFactory;
    await dropOldIdentities(refusing, NOW);
  });
});
