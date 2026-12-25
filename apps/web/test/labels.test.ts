import { describe, expect, it } from "vitest";
import { readLabels, writeLabel } from "../src/lib/labels.ts";

const VAULT = "0x3BEcaAD00C0A5e089c9eE3460a83009dCC47056F";
const OLD = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207";

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    raw: data,
  };
}

describe("app labels", () => {
  const KEY = `nullfetch.labels.v2.${VAULT.toLowerCase()}`;

  // Every vault numbers its sessions from 1. Kept by number alone, a label given on the last vault showed up on
  // somebody else's app on this one.
  it("belong to one vault, however its address is written", () => {
    const storage = store();
    writeLabel(OLD, 4n, "research agent", storage);
    expect(readLabels(VAULT, storage)).toEqual({});
    writeLabel(VAULT, 4n, "price bot", storage);
    expect(readLabels(VAULT.toLowerCase() as `0x${string}`, storage)).toEqual({ "4": "price bot" });
    expect(readLabels(OLD, storage)).toEqual({ "4": "research agent" });
  });

  it("round-trips one label", () => {
    const storage = store();
    writeLabel(VAULT, 7n, "research agent", storage);
    expect(readLabels(VAULT, storage)["7"]).toBe("research agent");
  });

  it("removes a label when it is cleared", () => {
    const storage = store();
    writeLabel(VAULT, 7n, "research agent", storage);
    writeLabel(VAULT, 7n, "   ", storage);
    expect(readLabels(VAULT, storage)["7"]).toBeUndefined();
  });

  it("caps the length, so one row cannot push the others off the screen", () => {
    const storage = store();
    writeLabel(VAULT, 1n, "x".repeat(200), storage);
    expect(readLabels(VAULT, storage)["1"]).toHaveLength(64);
  });

  it("returns nothing rather than throwing on a corrupt store", () => {
    expect(readLabels(VAULT, store({ [KEY]: "{not json" }))).toEqual({});
    expect(readLabels(VAULT, store({ [KEY]: "[1,2,3]" }))).toEqual({});
    expect(readLabels(VAULT, store({ [KEY]: '{"1":5}' }))).toEqual({});
  });
});
