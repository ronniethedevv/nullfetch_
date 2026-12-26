import { describe, expect, it } from "vitest";
import { STEPS } from "../src/lib/steps.ts";

/**
 * The six steps are the flows from the architecture doc, written for a reader. These tests hold the
 * page to that: six of them, in order, each saying what the step makes public. The last one is the
 * one that matters most, because "you can always get your money out" is the claim the contract is
 * built around.
 */
describe("the six steps", () => {
  it("has six, in the order of the flows", () => {
    expect(STEPS).toHaveLength(6);
    expect(STEPS.map((step) => step.title)).toEqual([
      "Put money in",
      "Give an app its own budget",
      "The app calls the API",
      "Usage settles on chain",
      "You revoke, or the app expires",
      "Take your money out",
    ]);
  });

  it("says what each step makes public", () => {
    for (const step of STEPS) {
      expect(step.visible.length).toBeGreaterThan(20);
      expect(step.visible.endsWith(".")).toBe(true);
    }
  });

  it("explains each step rather than naming it", () => {
    for (const step of STEPS) {
      expect(`${step.brief} ${step.more}`.length).toBeGreaterThan(120);
    }
  });

  it("names the public amounts at both ends and nowhere in between", () => {
    const [deposit, , , , , withdraw] = STEPS;
    expect(deposit?.visible).toContain("public");
    expect(withdraw?.visible).toContain("public");
    for (const step of STEPS.slice(1, 5)) {
      expect(step.visible).not.toContain("amount");
    }
  });

  it("does not promise more than the contract does", () => {
    const copy = STEPS.map((step) => `${step.title} ${step.brief} ${step.more} ${step.visible}`)
      .join(" ")
      .toLowerCase();
    for (const word of ["anonymous", "untraceable", "fully private", "unstoppable", "military-grade"]) {
      expect(copy).not.toContain(word);
    }
    expect(copy).toContain("withdraw your free balance");
  });

  it("says who acts at each step, and keeps what is always shown short", () => {
    expect(STEPS.map((step) => step.by)).toEqual(["Buyer", "Buyer", "App", "Gate", "Buyer", "Buyer"]);
    for (const step of STEPS) {
      expect(step.brief.length).toBeLessThan(150);
      expect(step.brief).toMatch(/\.$/);
      expect(step.more).toMatch(/\.$/);
    }
  });

  // What the token and the protocol can do is outside the contract, so the claim stops where the contract does.
  it("says what can stop a withdrawal and what cannot", () => {
    const out = STEPS.at(-1);
    expect(out?.brief).toMatch(/upgrade path in NullFetch can stop it/);
    expect(out?.more).toMatch(/Zama's protocol and the cUSDC token each have a pause and a list of blocked addresses/);
    expect(out?.more).toMatch(/owner can upgrade it/);
  });

  it("keeps the house style: no em dashes", () => {
    for (const step of STEPS) {
      expect(`${step.title} ${step.brief} ${step.more} ${step.visible}`).not.toContain("\u2014");
    }
  });
});
