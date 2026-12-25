import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Receipt } from "@nullfetch/client";

/** Keeps a receipt with the answer it is for, and says where. */
export interface ReceiptFolder {
  keep(receipt: Receipt, answer: Uint8Array): Promise<{ receipt: string; answer: string }>;
}

/** Two files for each, readable by this user only: together they show what an agent asked and was told. */
export function openReceipts(folder: string): ReceiptFolder {
  return {
    async keep(receipt, answer) {
      const { sessionId, nonce } = receipt.request;
      const name = join(folder, `${sessionId}-${nonce.slice(-32)}`);
      const files = { receipt: `${name}.json`, answer: `${name}.answer` };
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(files.answer, answer, { mode: 0o600 });
      await writeFile(files.receipt, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
      return files;
    },
  };
}
