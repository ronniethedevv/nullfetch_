import { describe, expect, it } from "vitest";
import { readLabels, writeLabel } from "../src/lib/labels.ts";

function store(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    raw: data,
  };
}

describe("app labels", () => {
  it("round-trips one label", () => {
    const storage = store();
    writeLabel(7n, "research agent", storage);
    expect(readLabels(storage)["7"]).toBe("research agent");
  });

  it("removes a label when it is cleared", () => {
    const storage = store();
    writeLabel(7n, "research agent", storage);
    writeLabel(7n, "   ", storage);
    expect(readLabels(storage)["7"]).toBeUndefined();
  });

  it("caps the length, so one row cannot push the others off the screen", () => {
    const storage = store();
    writeLabel(1n, "x".repeat(200), storage);
    expect(readLabels(storage)["1"]).toHaveLength(64);
  });

  it("returns nothing rather than throwing on a corrupt store", () => {
    expect(readLabels(store({ "nullfetch.labels.v1": "{not json" }))).toEqual({});
    expect(readLabels(store({ "nullfetch.labels.v1": "[1,2,3]" }))).toEqual({});
    expect(readLabels(store({ "nullfetch.labels.v1": '{"1":5}' }))).toEqual({});
  });
});
