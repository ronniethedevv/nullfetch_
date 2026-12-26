import { describe, expect, it } from "vitest";
import {
  MAX_UINT64,
  amountProblem,
  explorerAddress,
  explorerTx,
  formatAmount,
  formatBytes,
  formatTimestamp,
  parseAmount,
  shortAddress,
  timeAgo,
  timeUntil,
} from "../src/lib/format.ts";

describe("addresses", () => {
  it("shortens as the UI spec asks", () => {
    expect(shortAddress("0x1234567890abcdef1234567890abcdef12345678")).toBe("0x1234…5678");
  });

  it("leaves anything that is not an address alone", () => {
    expect(shortAddress("not-an-address")).toBe("not-an-address");
    expect(shortAddress(undefined)).toBe("");
  });
});

describe("amounts", () => {
  // Base units throughout: a 6-decimal token loses precision in a double long before a buyer
  // notices, and the number a buyer sees has to be exact.
  it("formats base units and trims trailing zeros", () => {
    expect(formatAmount(1_000_000n, 6)).toBe("1");
    expect(formatAmount(1_500_000n, 6)).toBe("1.5");
    expect(formatAmount(1n, 6)).toBe("0.000001");
    expect(formatAmount(0n, 6)).toBe("0");
    expect(formatAmount(123_456_789n, 6)).toBe("123.456789");
  });

  it("groups thousands when asked", () => {
    expect(formatAmount(1_234_567_000_000n, 6, { group: true })).toBe("1,234,567");
  });

  it("handles zero decimals and negatives", () => {
    expect(formatAmount(42n, 0)).toBe("42");
    expect(formatAmount(-1_500_000n, 6)).toBe("-1.5");
  });

  it("parses what a buyer types", () => {
    expect(parseAmount("1", 6)).toBe(1_000_000n);
    expect(parseAmount("1.5", 6)).toBe(1_500_000n);
    expect(parseAmount("0.000001", 6)).toBe(1n);
    expect(parseAmount(" 2 ", 6)).toBe(2_000_000n);
    expect(parseAmount("1.", 6)).toBe(1_000_000n);
  });

  // Accepting more decimals than the token has would round the buyer's input silently, and the
  // rounding would only show up in what was actually set aside.
  it("refuses more decimals than the token has", () => {
    expect(parseAmount("1.0000001", 6)).toBe(undefined);
  });

  it("refuses anything that is not a plain number", () => {
    for (const input of ["", " ", ".", "1e6", "-1", "1,000", "abc", "0x1"]) {
      expect(parseAmount(input, 6), input).toBe(undefined);
    }
  });

  it("refuses more than the contracts can hold", () => {
    expect(parseAmount("18446744073709.551615", 6)).toBe(MAX_UINT64);
    expect(parseAmount("18446744073709.551616", 6)).toBe(undefined);
  });

  it("says what is wrong with an amount, and nothing about one that will do", () => {
    for (const fine of ["", "  ", "1", " 2.5 ", ".5", "0.000001"]) expect(amountProblem(fine, 6), fine).toBe(undefined);
    expect(amountProblem("0", 6)).toMatch(/more than 0/);
    expect(amountProblem("0.0", 6)).toMatch(/more than 0/);
    expect(amountProblem("1,5", 6)).toMatch(/dot for the decimals/);
    expect(amountProblem("1,000.50", 6)).toMatch(/commas/);
    for (const text of ["-1", "abc", "1e3", ".", "1.2.3"]) expect(amountProblem(text, 6), text).toMatch(/plain number/);
    expect(amountProblem("0.0000001", 6)).toMatch(/smallest amount is 0\.000001/);
    expect(amountProblem("99999999999999", 6)).toMatch(/more than the contract can hold/);
  });

  it("round-trips", () => {
    for (const text of ["0", "1", "1.5", "0.000001", "999999.123456"]) {
      const units = parseAmount(text, 6);
      expect(units).not.toBe(undefined);
      expect(formatAmount(units as bigint, 6)).toBe(text === "0" ? "0" : text);
    }
  });
});

describe("explorer links", () => {
  it("builds transaction and address links without doubling the slash", () => {
    expect(explorerTx("https://testnet.bscscan.com/", "0xabc")).toBe("https://testnet.bscscan.com/tx/0xabc");
    expect(explorerAddress("https://testnet.bscscan.com", "0xabc")).toBe("https://testnet.bscscan.com/address/0xabc");
  });
});

describe("sizes", () => {
  it("uses the unit a person would", () => {
    expect([512, 1_024, 65_536, 1_048_576, 1_572_864].map(formatBytes)).toEqual([
      "512 bytes",
      "1 KB",
      "64 KB",
      "1 MB",
      "1.5 MB",
    ]);
  });
});

describe("time", () => {
  const now = new Date("2026-12-20T12:00:00Z");

  // Rounded down to the unit shown: "in 2 hours" with 2h59m left is the reading that cannot make
  // a buyer think they have longer than they do.
  it("rounds down to the unit it shows", () => {
    expect(timeUntil(new Date("2026-12-20T14:59:00Z"), now)).toBe("in 2 hours");
    expect(timeUntil(new Date("2026-12-20T13:00:00Z"), now)).toBe("in 1 hour");
    expect(timeUntil(new Date("2026-12-20T12:01:30Z"), now)).toBe("in 1 minute");
    expect(timeUntil(new Date("2026-12-20T12:00:30Z"), now)).toBe("in 30s");
    expect(timeUntil(new Date("2026-12-23T12:00:00Z"), now)).toBe("in 3 days");
  });

  it("says how long ago something was, and never that it is still to come", () => {
    const at = now.getTime();
    const ago = (seconds: number): string => timeAgo(at - seconds * 1_000, at);
    expect([ago(0), ago(59), ago(60), ago(150)]).toEqual(["just now", "just now", "1 minute ago", "2 minutes ago"]);
    expect([ago(3_600), ago(7_200)]).toEqual(["1 hour ago", "2 hours ago"]);
    expect([ago(86_400), ago(200_000)]).toEqual(["1 day ago", "2 days ago"]);
    expect(ago(-300)).toBe("just now");
  });

  it("says now for a time that has passed", () => {
    expect(timeUntil(new Date("2026-12-20T11:59:00Z"), now)).toBe("now");
  });

  it("formats a timestamp from the chain", () => {
    expect(formatTimestamp(1_766_000_000n)).toMatch(/2025|2026/);
  });
});
