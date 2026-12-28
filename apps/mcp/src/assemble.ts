import { join } from "node:path";
import { createGuard, inFolder, openDayBook } from "@nullfetch/helper/src/limits.ts";
import { createAgent } from "./agent.ts";
import type { Agent } from "./agent.ts";
import { openKeyStore } from "./keys.ts";
import { openReceipts } from "./receipts.ts";
import type { Settings } from "./settings.ts";
import { openTotals } from "./totals.ts";
import { readVault } from "./vault.ts";

/** How requests leave. Everything the agent sends goes through this one `fetch`, reads of the chain included. */
export interface Way {
  fetch: typeof globalThis.fetch;
  open?: (origin: string) => Promise<void>;
}

/** The agent's tools as the program serves them. Without a way of its own, everything goes directly. */
export function assemble(settings: Settings, way?: Way): Agent {
  const { home, chainId, vault, limits, rpcUrl } = settings;
  const routed = way === undefined ? {} : { fetch: way.fetch };
  return createAgent({
    ...settings,
    ...routed,
    openWay: way?.open,
    keys: openKeyStore(home),
    // By vault, because each one numbers its sessions from 1.
    totals: openTotals(join(home, "calls", `${chainId}-${vault}`)),
    receipts: openReceipts(join(home, "receipts", `${chainId}-${vault}`)),
    guard: createGuard({ ...routed, limits, days: openDayBook(inFolder(join(home, "spent", String(chainId)))) }),
    vault: readVault(vault, rpcUrl, way?.fetch),
    vaultAddress: vault,
  });
}
