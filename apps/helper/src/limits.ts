import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { askSite, canonicalizeTarget, isFreePage } from "@nullfetch/client";
// By file rather than through `@nullfetch/gate`, whose index loads the Zama SDK.
import { parseRoutes } from "@nullfetch/gate/src/routes.ts";
import type { RouteTable } from "@nullfetch/gate/src/routes.ts";
import { formatUnits, parseUnits } from "viem";

/** What cUSDC reports on chain 97. */
const TOKEN_DECIMALS = 6;

/** Long enough that a run of calls asks once, and short enough that a new price is soon seen. */
const PRICES_KEPT_MS = 60_000;

/** The most that may be spent from this machine, in the token's base units. The vault knows nothing of it. */
export interface Limits {
  perCall?: bigint | undefined;
  perDay?: bigint | undefined;
}

/** A call that was held back before anything was signed or sent. */
export class OverLimit extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "OverLimit";
  }
}

export interface PlannedCall {
  /** The seller. */
  origin: string;
  method: string;
  /** With its query, or the whole URL. */
  path: string;
  /** The session's price, which was fixed when it opened. */
  pricePerCall: bigint;
}

export interface Guard {
  /**
   * Holds the price of a call against the limits, or throws `OverLimit`.
   *
   * What comes back is called with what the call turned out to cost, as a multiple of the price. When that never
   * becomes known it is not called, and the call goes on counting at the price it was held at.
   */
  hold(call: PlannedCall): Promise<(units: number) => Promise<void>>;
  /** The limits and what is used of them today, or undefined when there are none. */
  describe(): Promise<string | undefined>;
}

/**
 * Stops a program that has got stuck in a loop, or an answer that costs far more than anyone meant to pay.
 *
 * The buyer's budget is what binds a seller and an agent. This is here for mistakes: it runs on the same machine as
 * the agent, and an agent that can run commands can go round it.
 *
 * A session's price cannot change once it is open, but a seller sets how many times that price each route costs and
 * can change it at any moment. So a call is priced from the seller's own list just before it is sent. When there is
 * no price to be had, it is not sent.
 */
export function createGuard(options: {
  limits: Limits;
  days: DayBook;
  fetch?: typeof globalThis.fetch;
  /** Milliseconds. */
  now?: () => number;
}): Guard {
  const { limits, days } = options;
  const { perCall, perDay } = limits;
  const now = options.now ?? Date.now;
  const prices = new Map<string, { until: number; table: Promise<RouteTable | undefined> }>();
  /** Sellers whose answer said it cost more than one call may. */
  const dear = new Map<string, bigint>();
  const today = (): string => new Date(now()).toISOString().slice(0, 10);

  function pricesOf(origin: string): Promise<RouteTable | undefined> {
    const known = prices.get(origin);
    if (known !== undefined && known.until > now()) return known.table;
    const table = askSite(origin, options.fetch === undefined ? {} : { fetch: options.fetch }).then((info) => {
      try {
        if (info !== undefined) {
          return parseRoutes(
            info.routes.map(({ method, path, units }) => `${method === "any" ? "*" : method} ${path} x${units}`),
          );
        }
      } catch {
        // A list that says two things about one route, or nothing at all.
      }
      prices.delete(origin);
      return undefined;
    });
    prices.set(origin, { until: now() + PRICES_KEPT_MS, table });
    return table;
  }

  async function take(amount: bigint, most: bigint): Promise<(actual: bigint) => Promise<void>> {
    const correct = await days.take(today(), amount, most).catch(() => {
      throw new OverLimit(
        "What was spent today could not be read or written, so the limit cannot be kept. Nothing was sent.",
      );
    });
    if (correct !== undefined) return correct;
    throw new OverLimit(
      `That call costs ${money(amount)}, which would go over the limit of ${money(most)} a day set here. A new day starts at 00:00 UTC. Nothing was sent.`,
    );
  }

  return {
    async hold({ origin, method, path, pricePerCall }) {
      if (perCall === undefined && perDay === undefined) return async () => {};
      // Not an address at all, which the client says better.
      if (!URL.canParse(path, origin)) return async () => {};
      const target = canonicalizeTarget(new URL(path, origin), method);
      if (isFreePage(target.path.split("?", 1)[0] ?? "")) return async () => {};

      const charged = dear.get(origin);
      if (charged !== undefined && perCall !== undefined) {
        throw new OverLimit(
          `${origin} has charged ${money(charged)} for one call, and the limit here is ${money(perCall)}. It is not called again until this is restarted. Nothing was sent.`,
        );
      }
      const units = (await pricesOf(origin))?.unitsFor(target.method, target.path);
      if (units === undefined) {
        throw new OverLimit(
          `There is a spending limit here, and ${origin} gives no price for that method and path, so it could not be checked. Nothing was sent.`,
        );
      }
      const amount = units * pricePerCall;
      if (perCall !== undefined && amount > perCall) {
        throw new OverLimit(
          `That call costs ${money(amount)}, and the most one call may cost here is ${money(perCall)}. Nothing was sent.`,
        );
      }
      const correct = perDay === undefined ? async () => {} : await take(amount, perDay);
      return async (cost) => {
        const actual = BigInt(cost) * pricePerCall;
        if (perCall !== undefined && actual > perCall) dear.set(origin, actual);
        // The call is over. One that cannot be corrected goes on counting at the price it was held at.
        await correct(actual).catch(() => {});
      };
    },

    async describe() {
      if (perCall === undefined && perDay === undefined) return undefined;
      const most = [
        ...(perCall === undefined ? [] : [`${money(perCall)} for one call`]),
        ...(perDay === undefined
          ? []
          : [`${money(perDay)} a day, of which ${money(await days.spent(today()))} is used`]),
      ];
      return `The most that may be spent from here: ${most.join(", and ")}.`;
    },
  };
}

/** What was spent on each day, a day being a date in UTC. */
export interface DayBook {
  /**
   * Adds an amount to a day unless that would take it over `most`, and gives back a way to correct it.
   * Undefined when there is no room.
   */
  take(day: string, amount: bigint, most: bigint): Promise<((actual: bigint) => Promise<void>) | undefined>;
  spent(day: string): Promise<bigint>;
}

/** Where a day book keeps its lines. They are only ever added. */
export interface Pages {
  add(day: string, line: string): Promise<void>;
  read(day: string): Promise<string[]>;
}

/**
 * A day book that several programs can write in at once.
 *
 * Each call writes its line first and then reads the page, and counts what stands above it. Reading before writing
 * would let two calls each see room for one and both go out. A later line for the same call replaces its amount.
 */
export function openDayBook(pages: Pages): DayBook {
  async function amounts(day: string): Promise<Map<string, bigint>> {
    const calls = new Map<string, bigint>();
    for (const line of await pages.read(day)) {
      const [, call, amount] = /^([0-9a-f]{16}) (\d+)$/.exec(line) ?? [];
      // Setting a key again keeps its place in the order.
      if (call !== undefined && amount !== undefined) calls.set(call, BigInt(amount));
    }
    return calls;
  }

  return {
    async take(day, amount, most) {
      const call = randomBytes(8).toString("hex");
      const correct = (actual: bigint): Promise<void> => pages.add(day, `${call} ${actual}`);
      await correct(amount);
      const calls = [...(await amounts(day))];
      const own = calls.findIndex(([id]) => id === call);
      if (own === -1) throw new Error("the day's spending could not be read back");
      const total = calls.slice(0, own + 1).reduce((sum, [, held]) => sum + held, 0n);
      if (total <= most) return correct;
      await correct(0n);
      return undefined;
    },

    async spent(day) {
      return [...(await amounts(day)).values()].reduce((sum, held) => sum + held, 0n);
    },
  };
}

/** Gone when the program ends. */
export function inMemory(): Pages {
  const days = new Map<string, string[]>();
  return {
    add: async (day, line) => void days.set(day, [...(days.get(day) ?? []), line]),
    read: async (day) => days.get(day) ?? [],
  };
}

/** A file for each day, shared by every program given the same folder. */
export function inFolder(folder: string): Pages {
  return {
    async add(day, line) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await appendFile(join(folder, day), `${line}\n`, { mode: 0o600 });
    },
    async read(day) {
      try {
        return (await readFile(join(folder, day), "utf8")).split("\n");
      } catch (error) {
        if ((error as { code?: unknown }).code === "ENOENT") return [];
        throw error;
      }
    },
  };
}

/** An amount someone typed, such as `0.05`, or undefined when it is not one that could be a limit. */
export function readAmount(text: string | undefined): bigint | undefined {
  if (text === undefined || !/^\d{1,12}(\.\d{1,6})?$/.test(text)) return undefined;
  const amount = parseUnits(text, TOKEN_DECIMALS);
  return amount === 0n ? undefined : amount;
}

function money(amount: bigint): string {
  return `${formatUnits(amount, TOKEN_DECIMALS)} cUSDC`;
}
