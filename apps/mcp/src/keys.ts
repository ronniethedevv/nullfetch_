import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Hex, PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/** The keys an agent signs with. Each one is good for what a buyer approved it for, and nothing else. */
export interface KeyStore {
  list(): Promise<PrivateKeyAccount[]>;
  create(): Promise<PrivateKeyAccount>;
}

/**
 * Keys in a folder, one file each, named by address.
 *
 * One file each so that two agents started together can both add a key, where one shared file would
 * keep only the second. The files are for this user alone, which keeps out other accounts on the
 * machine. It does not keep out the agent: one that can run commands can read them. What limits that
 * is the budget and the expiry the buyer chose.
 */
export function openKeyStore(home: string): KeyStore {
  const folder = join(home, "keys");
  return {
    async list() {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch (error) {
        if ((error as { code?: unknown }).code === "ENOENT") return [];
        throw error;
      }
      return Promise.all(names.filter((name) => /^0x[0-9a-fA-F]{40}$/.test(name)).map((name) => read(folder, name)));
    },

    async create() {
      const key = generatePrivateKey();
      const account = privateKeyToAccount(key);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // Under another name until it is whole, or an agent started at the same moment could read half a key.
      const unfinished = join(folder, `.${account.address}`);
      await writeFile(unfinished, key, { flag: "wx", mode: 0o600 });
      await rename(unfinished, join(folder, account.address));
      return account;
    },
  };
}

async function read(folder: string, name: string): Promise<PrivateKeyAccount> {
  try {
    const account = privateKeyToAccount((await readFile(join(folder, name), "utf8")).trim() as Hex);
    if (account.address.toLowerCase() === name.toLowerCase()) return account;
  } catch {
    // Not the cause itself, which can quote the key.
  }
  throw new Error(`The key file ${join(folder, name)} is damaged. Move it out of that folder to go on without it.`);
}
