import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RECEIPT_SECONDS } from "../../../packages/gate/src/receipts.ts";
import { TROUBLE } from "../src/lib/trouble.ts";

/** Someone reads these when their money seems to be stuck, so each number in them is held to what sets it. */
describe("what to do when something goes wrong", () => {
  const VAULT = readFileSync(new URL("../../../contracts/src/NullFetchVault.sol", import.meta.url), "utf8");
  const answerTo = (what: string) => TROUBLE.find((row) => row.what === what)?.then ?? "";

  it("covers no answer, a wrong one, the cost, a seller who is gone and a change of mind", () => {
    expect(TROUBLE.map(({ what }) => what)).toEqual([
      "No answer",
      "A wrong answer",
      "The cost looks too high",
      "The seller disappears",
      "You want to stop",
    ]);
  });

  it("gives the times that the contract and the gate keep", () => {
    expect(VAULT).toMatch(/uint64 public constant GRACE = 2 hours;/);
    expect(answerTo("The seller disappears")).toContain("Two hours later");
    expect(RECEIPT_SECONDS).toBe(600);
    expect(answerTo("A wrong answer")).toContain("For ten minutes");
  });

  it("does not promise a refund, or a free call to someone who hung up", () => {
    expect(answerTo("A wrong answer")).toContain("A refund is up to the seller.");
    expect(answerTo("No answer")).toContain("the call may still count");
  });

  it("is short enough to read when something is already wrong", () => {
    for (const { what, then } of TROUBLE) {
      expect(then.length, what).toBeLessThan(140);
      expect(then, what).toMatch(/\.$/);
    }
  });
});
