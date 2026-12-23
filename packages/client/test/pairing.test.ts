import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { isCredentialHeader, pairingCode } from "../src/index.ts";

const ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

describe("the pairing code", () => {
  // Pinned, because an agent installed today has to agree with the page as it is next year.
  it("does not change for an address", () => {
    expect(pairingCode(ADDRESS)).toBe("YXJY-7DX8-Y7D6");
  });

  it("is the same however the address is written", () => {
    expect(pairingCode(ADDRESS.toLowerCase() as typeof ADDRESS)).toBe(pairingCode(ADDRESS));
  });

  it("is three groups of four, with nothing that is misread", () => {
    for (let index = 0; index < 50; index += 1) {
      const code = pairingCode(privateKeyToAccount(generatePrivateKey()).address);
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    }
  });

  it("changes with any part of the address", () => {
    const others = [0, 10, 39].map((index) => {
      const digits = [...ADDRESS.slice(2).toLowerCase()];
      digits[index] = digits[index] === "1" ? "2" : "1";
      return pairingCode(`0x${digits.join("")}`);
    });
    expect(new Set([...others, pairingCode(ADDRESS)]).size).toBe(4);
  });
});

describe("headers that carry a key", () => {
  it("are known by the words in their names", () => {
    for (const name of ["Authorization", "x-api-key", "X_API_KEY", "Cookie", "openai-organization", "x-auth-token"]) {
      expect(isCredentialHeader(name), name).toBe(true);
    }
  });

  it("are not every header with a similar word", () => {
    for (const name of ["accept", "content-type", "Idempotency-Key", "x-author", "keyboard", "anthropic-version"]) {
      expect(isCredentialHeader(name), name).toBe(false);
    }
  });
});
