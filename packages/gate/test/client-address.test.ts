import { describe, expect, it } from "vitest";
import { readClientAddress, truncateAddress } from "../src/client-address.ts";

function headers(entries: Record<string, string>): Headers {
  return new Headers(entries);
}

describe("reading the caller's address", () => {
  it("uses the socket address when nothing is in front of the app", () => {
    const found = readClientAddress(headers({ "x-forwarded-for": "1.2.3.4" }), "203.0.113.9", { trustedHops: 0 });

    // With no proxy configured, the header is the caller's own writing and the socket is the fact.
    expect(found).toBe("203.0.113.9");
  });

  // One proxy in front: it appended the address it received the connection from, which is the
  // caller's, so the caller is the last entry.
  it("counts from the right by the configured hop count", () => {
    const found = readClientAddress(headers({ "x-forwarded-for": "198.51.100.7" }), "10.0.0.1", {
      trustedHops: 1,
    });

    expect(found).toBe("198.51.100.7");
  });

  it("walks back one entry per proxy", () => {
    const found = readClientAddress(headers({ "x-forwarded-for": "198.51.100.7, 172.16.0.5" }), "10.0.0.1", {
      trustedHops: 2,
    });

    expect(found).toBe("198.51.100.7");
  });

  // The leftmost entry is whatever the caller wrote, so a seller that read it could be told any
  // address at all.
  it("ignores an address the caller prepended", () => {
    const found = readClientAddress(headers({ "x-forwarded-for": "9.9.9.9, 198.51.100.7" }), "10.0.0.1", {
      trustedHops: 1,
    });

    expect(found).toBe("198.51.100.7");
  });

  it("gives up rather than guess when the header is shorter than the hop count", () => {
    expect(readClientAddress(headers({ "x-forwarded-for": "10.0.0.1" }), "10.0.0.1", { trustedHops: 3 })).toBe(
      undefined,
    );
    expect(readClientAddress(headers({}), "10.0.0.1", { trustedHops: 1 })).toBe(undefined);
  });

  it("prefers a host's own header when one is configured", () => {
    const found = readClientAddress(
      headers({ "cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "9.9.9.9" }),
      "10.0.0.1",
      { trustedHops: 1, trustedHeader: "cf-connecting-ip" },
    );

    expect(found).toBe("198.51.100.7");
  });

  it("falls back to the hop count when the host's header is absent", () => {
    const found = readClientAddress(headers({ "x-forwarded-for": "198.51.100.7" }), "10.0.0.1", {
      trustedHops: 1,
      trustedHeader: "cf-connecting-ip",
    });

    expect(found).toBe("198.51.100.7");
  });

  // The caller controls their own headers, so a header they can write is a header they can use to
  // dictate the answer. This answer is half of the browser Routing Report, and a caller who could
  // set it could make a run that was never routed report as routed.
  it("ignores the host's header when no proxy is configured, because then the caller wrote it", () => {
    const found = readClientAddress(headers({ "cf-connecting-ip": "1.2.3.4" }), "203.0.113.9", {
      trustedHops: 0,
      trustedHeader: "cf-connecting-ip",
    });

    expect(found).toBe("203.0.113.9");
  });

  // A host that sets this header sets one value. More than one means the caller wrote the rest, and
  // reading either end of that list is reading something the caller chose.
  it("refuses the host's header when it carries more than one value", () => {
    const found = readClientAddress(
      headers({ "cf-connecting-ip": "1.2.3.4, 198.51.100.7", "x-forwarded-for": "198.51.100.7" }),
      "10.0.0.1",
      { trustedHops: 1, trustedHeader: "cf-connecting-ip" },
    );

    expect(found).toBe("198.51.100.7");
  });

  it("reduces IPv4-mapped and bracketed forms to one spelling", () => {
    expect(readClientAddress(headers({}), "::ffff:203.0.113.9", { trustedHops: 0 })).toBe("203.0.113.9");
    expect(readClientAddress(headers({ "x-forwarded-for": "[2001:db8::1]" }), undefined, { trustedHops: 1 })).toBe(
      "2001:db8::1",
    );
  });
});

describe("what a report may carry", () => {
  // The Routing Report is uploaded as a workflow artifact, and its direct leg records whoever ran
  // it. A full address there would be someone's home or mobile address in a public file.
  it("keeps enough of an address to compare networks and no more", () => {
    expect(truncateAddress("198.51.100.7")).toBe("198.51.0.0/16");
    expect(truncateAddress("2001:db8:1234::1")).toBe("2001:db8::/32");
  });

  it("is undefined for an absent or unreadable address", () => {
    expect(truncateAddress(undefined)).toBe(undefined);
    expect(truncateAddress("not-an-address")).toBe(undefined);
  });
});
