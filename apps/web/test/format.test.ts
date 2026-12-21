import { describe, expect, it } from "vitest";
import {
  explorerAddress,
  explorerTx,
  formatAmount,
  formatTimestamp,
  parseAmount,
  shortAddress,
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

  it("says now for a time that has passed", () => {
    expect(timeUntil(new Date("2026-12-20T11:59:00Z"), now)).toBe("now");
  });

  it("formats a timestamp from the chain", () => {
    expect(formatTimestamp(1_766_000_000n)).toMatch(/2025|2026/);
  });
});
