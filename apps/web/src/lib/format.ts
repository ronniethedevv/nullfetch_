/**
 * Formatting the app shares across screens.
 *
 * Nothing here touches the chain or the SDK, so it is all unit tested. Amounts are `bigint` base
 * units everywhere: a number would lose precision on a 6-decimal token long before a buyer
 * noticed, and the number a buyer sees is the one thing in this app that has to be exact.
 */

/** `0x1234…abcd`, as the UI spec asks for. */
export function shortAddress(address: string | undefined): string {
  if (address === undefined) return "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Base units as a decimal string, trailing zeros trimmed.
 *
 * Written out rather than taken from viem's `formatUnits` so the trimming and the grouping are
 * this app's own and stay the same everywhere a number appears.
 */
export function formatAmount(value: bigint, decimals: number, options: { group?: boolean } = {}): string {
  if (decimals < 0) throw new RangeError("decimals cannot be negative");
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString(10).padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = decimals === 0 ? "" : digits.slice(digits.length - decimals).replace(/0+$/, "");
  const head = options.group === true ? group(whole) : whole;
  return `${negative ? "-" : ""}${head}${fraction.length > 0 ? `.${fraction}` : ""}`;
}

/** The largest amount the contracts can hold. */
export const MAX_UINT64 = 2n ** 64n - 1n;

/** A decimal the user typed, as base units, or `undefined` when it is not an amount the contracts can hold. */
export function parseAmount(input: string, decimals: number): bigint | undefined {
  const trimmed = input.trim();
  if (!/^\d*(\.\d*)?$/.test(trimmed) || trimmed.length === 0 || trimmed === ".") return undefined;
  const [whole = "0", fraction = ""] = trimmed.split(".");
  // More decimals than the token has is a silent rounding, so it is refused instead.
  if (fraction.length > decimals) return undefined;
  const units = BigInt(`${whole}${fraction.padEnd(decimals, "0")}`);
  return units > MAX_UINT64 ? undefined : units;
}

/** What is wrong with an amount someone typed, or `undefined` for one that will do and for an empty box. */
export function amountProblem(input: string, decimals: number): string | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return undefined;
  const units = parseAmount(trimmed, decimals);
  if (units === 0n) return "Enter more than 0.";
  if (units !== undefined) return undefined;
  if (/^[\d.]*,[\d.,]*$/.test(trimmed)) return "Use a dot for the decimals and leave out the commas, as in 2.5.";
  if (!/^(\d+\.?\d*|\.\d+)$/.test(trimmed)) return "Enter a plain number, such as 2.5.";
  const places = trimmed.split(".")[1]?.length ?? 0;
  return places > decimals
    ? `The smallest amount is ${formatAmount(1n, decimals)}.`
    : "That is more than the contract can hold.";
}

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** A transaction's page on the explorer, so every transaction in the UI can be checked. */
export function explorerTx(explorer: string, hash: string): string {
  return `${explorer.replace(/\/$/, "")}/tx/${hash}`;
}

export function explorerAddress(explorer: string, address: string): string {
  return `${explorer.replace(/\/$/, "")}/address/${address}`;
}

/**
 * A time in the future, in words, for an expiry or a settlement window.
 *
 * Rounded down to the unit shown: "in 2 hours" while 2 hours 59 minutes remain is the reading
 * that cannot mislead a buyer into thinking they have longer than they do.
 */
export function timeUntil(target: Date, now: Date = new Date()): string {
  const seconds = Math.floor((target.getTime() - now.getTime()) / 1000);
  if (seconds <= 0) return "now";
  if (seconds < 60) return `in ${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.floor(hours / 24);
  return `in ${days} day${days === 1 ? "" : "s"}`;
}

/** A size in the unit a person would use, as in 1 MB or 64 KB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const [size, unit] = bytes < 1024 ** 2 ? [bytes / 1024, "KB"] : [bytes / 1024 ** 2, "MB"];
  return `${Number(size.toFixed(1))} ${unit}`;
}

/** How long ago something was, in words. A clock that runs behind the other one's makes it now, never the future. */
export function timeAgo(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** A local date and time, for an expiry the buyer has to plan around. */
export function formatTimestamp(seconds: bigint | number): string {
  const ms = Number(seconds) * 1000;
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
