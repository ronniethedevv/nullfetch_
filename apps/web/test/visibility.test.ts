import { describe, expect, it } from "vitest";
import {
  ENCRYPTED_VALUES,
  LIMITATIONS,
  NETWORK,
  NEVER_GRANTED,
  PUBLIC_FACTS,
  TABLE_CAVEATS,
  READER_COLUMNS,
  readableBy,
} from "../src/lib/visibility.ts";

const TABLE_CAVEAT = TABLE_CAVEATS.join(" ");

/**
 * The page says who can read each encrypted value, and the contract decides that. These tests hold
 * the page to the architecture doc's binding table: a row that gained a reader, or a page that
 * started telling someone their numbers are private from a party that can in fact read them, fails
 * here rather than shipping as a sentence nobody re-checks.
 */
describe("who can read each encrypted value", () => {
  it("lists the four values the contract grants, plus the one it grants to no account", () => {
    expect(ENCRYPTED_VALUES).toHaveLength(6);
    expect(ENCRYPTED_VALUES.filter((row) => row.readers.length === 0)).toHaveLength(1);
  });

  it("never names anyone the table never grants", () => {
    const everyReader = ENCRYPTED_VALUES.flatMap((row) => row.readers)
      .join(" ")
      .toLowerCase();
    for (const party of NEVER_GRANTED) {
      expect(everyReader).not.toContain(party.toLowerCase());
    }
    // The words a page would most plausibly drift into using.
    for (const word of ["operator", "owner of the vault", "anyone", "the public"]) {
      expect(everyReader).not.toContain(word);
    }
  });

  it("gives the settler exactly the session's values and nothing else", () => {
    const withSettler = ENCRYPTED_VALUES.filter((row) => row.readers.some((reader) => reader.includes("settler")));
    expect(withSettler).toHaveLength(3);
    expect(withSettler.map((row) => row.what)).toEqual([
      "What you set aside for one app",
      "What that app has spent so far",
      "The most that app may spend in a day, and what it may reach today",
    ]);
  });

  it("names the person themselves on every value that has a reader at all", () => {
    for (const row of ENCRYPTED_VALUES) {
      if (row.readers.length === 0) continue;
      expect(row.readers[0]).toMatch(/^(you|that seller)$/);
    }
  });

  it("says what the table does not cover, because a reader can pass a value on", () => {
    expect(TABLE_CAVEAT).toMatch(/pass that right on/);
  });

  // The contract lets an API owner rotate the settler and re-grant it per session (`updateApi` plus
  // `refreshAcl`), and a grant cannot be taken back. The caveat used to say no function could add a
  // reader, which that pair makes false. These two pin the honest version in place.
  it("admits that the API owner can point the settler role at another address", () => {
    expect(TABLE_CAVEAT).toMatch(/settler key/i);
    expect(TABLE_CAVEAT).toMatch(/cannot be taken back/i);
  });

  it("says who else can decrypt, without a number the protocol's own team has not confirmed", () => {
    expect(TABLE_CAVEAT).toMatch(/A threshold of Zama's KMS nodes can decrypt/);
    expect(TABLE_CAVEAT).not.toMatch(/\d/);
  });

  it("still names everyone no function can ever add", () => {
    expect(TABLE_CAVEAT).toMatch(/no function, role or upgrade/i);
    for (const party of NEVER_GRANTED) expect(TABLE_CAVEAT.toLowerCase()).toContain(party.toLowerCase());
  });

  it("explains every reader beyond the person who owns the value", () => {
    for (const row of ENCRYPTED_VALUES) {
      if (row.readers.length > 1) expect(row.note).toBeDefined();
    }
  });
});

describe("the rest of the page", () => {
  it("names the price per call as the one public money value", () => {
    expect(PUBLIC_FACTS.join(" ")).toMatch(/price per call/i);
  });

  it("says plainly that routing hides nothing on chain", () => {
    const hidesNothing = NETWORK.find((part) => part.title === "What it does not hide");
    expect(hidesNothing?.body).toMatch(/Anything on chain/);
    expect(hidesNothing?.body).toMatch(/whatever route the calls take/);
  });

  it("names every path that is not routed", () => {
    const notRouted = NETWORK.find((part) => part.title === "What is not routed");
    expect(notRouted?.items).toHaveLength(3);
    expect(notRouted?.items?.join(" ")).toMatch(/MCP server and the helper/);
    expect(notRouted?.items?.join(" ")).toMatch(/wallet/i);
    expect(notRouted?.items?.join(" ")).toMatch(/relayer/i);
  });

  it("keeps the limitations as plain statements rather than reassurance", () => {
    expect(LIMITATIONS.length).toBeGreaterThanOrEqual(6);
    for (const limit of LIMITATIONS) {
      expect(limit.detail.length).toBeGreaterThan(40);
      expect(limit.detail).not.toMatch(/don't worry|no risk|completely safe|fully private/i);
    }
  });

  it("uses no em dashes anywhere, which the project's writing rules forbid", () => {
    const everything = [
      ...ENCRYPTED_VALUES.map((row) => `${row.what} ${row.readers.join(" ")} ${row.note ?? ""}`),
      ...PUBLIC_FACTS,
      ...NETWORK.map((part) => `${part.title} ${part.body ?? ""} ${(part.items ?? []).join(" ")}`),
      ...LIMITATIONS.map((limit) => `${limit.title} ${limit.detail}`),
      TABLE_CAVEAT,
    ].join(" ");
    expect(everything).not.toContain("\u2014");
  });
});

describe("the table drawn as a grid", () => {
  it("has a column for every reader a row names, so no grant can drop off the page", () => {
    const columns = READER_COLUMNS.map((column) => column.reader);
    for (const row of ENCRYPTED_VALUES) {
      for (const reader of row.readers) expect(columns, `${row.what}: ${reader}`).toContain(reader);
      expect(readableBy(row).filter(Boolean)).toHaveLength(row.readers.length);
    }
  });

  it("gives everyone else nothing that is encrypted", () => {
    expect(READER_COLUMNS.at(-1)).toEqual({ label: "Everyone else" });
    for (const row of ENCRYPTED_VALUES) expect(readableBy(row).at(-1), row.what).toBe(false);
  });
});
