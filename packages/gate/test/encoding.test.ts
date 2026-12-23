import { describe, expect, it } from "vitest";
import { isDecoded } from "../src/encoding.ts";

const coded = (coding?: string) => new Headers(coding === undefined ? {} : { "content-encoding": coding });

describe("whether fetch has already decoded a body", () => {
  it("is so for what it knows, alone or one on top of another", () => {
    for (const coding of ["gzip", "GZIP", "x-gzip", "deflate", "br", "gzip, br"]) {
      expect(isDecoded(coded(coding), "6.29.1"), coding).toBe(true);
    }
  });

  it("is not for anything else, which arrives as it was sent", () => {
    for (const coding of [undefined, "", "identity", "compress", "x-custom", "gzip, x-custom"]) {
      expect(isDecoded(coded(coding), "7.20.0"), String(coding)).toBe(false);
    }
  });

  it("depends on the version for zstd", () => {
    for (const [version, decoded] of [
      ["6.29.1", false],
      ["7.10.0", false],
      ["7.12.0", true],
      ["8.0.0", true],
    ] as const) {
      expect(isDecoded(coded("zstd"), version), version).toBe(decoded);
    }
  });
});
