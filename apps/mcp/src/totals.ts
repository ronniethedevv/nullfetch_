import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** What one session has cost, going by what the seller's own answers said. */
export interface Total {
  /** Calls that cost something. */
  calls: number;
  /** What those cost together, in units of the session's price. */
  units: bigint;
  /** Calls with no answer, or with one that does not say what it cost. Each may have been charged. */
  unclear: number;
}

/** A running total for each session. It outlives this process. */
export interface Totals {
  /** Notes a call that is about to be sent. */
  sent(sessionId: bigint): Promise<void>;
  /** Notes what one of them cost, 0 when it was free. Not used for a call where that never becomes known. */
  cost(sessionId: bigint, units: bigint): Promise<void>;
  read(sessionId: bigint): Promise<Total>;
}

const SENT = "sent";

/**
 * Totals in a folder: a file for each session, with a line for each call sent and one for what it cost.
 *
 * Lines are only ever added. Agents that share the folder can do that at the same moment, where a number read and
 * written back would lose one of theirs. A call is noted before it goes out because its answer may never come, or
 * this process may be stopped while it waits. It may have been charged all the same.
 */
export function openTotals(folder: string): Totals {
  const file = (sessionId: bigint): string => join(folder, sessionId.toString(10));

  async function add(sessionId: bigint, line: string): Promise<void> {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await appendFile(file(sessionId), `${line}\n`, { mode: 0o600 });
  }

  return {
    sent: (sessionId) => add(sessionId, SENT),
    cost: (sessionId, units) => add(sessionId, units.toString(10)),

    async read(sessionId) {
      let lines: string[] = [];
      try {
        lines = (await readFile(file(sessionId), "utf8")).split("\n");
      } catch (error) {
        if ((error as { code?: unknown }).code !== "ENOENT") throw error;
      }
      const costs = lines.filter((line) => /^\d+$/.test(line)).map(BigInt);
      return {
        calls: costs.filter((units) => units > 0n).length,
        units: costs.reduce((total, units) => total + units, 0n),
        unclear: Math.max(0, lines.filter((line) => line === SENT).length - costs.length),
      };
    },
  };
}
