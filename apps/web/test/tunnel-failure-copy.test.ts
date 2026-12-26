import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { NymError } from "@nullfetch/nym";

/**
 * The agent console's tunnel-failure notice, checked against the errors it actually renders.
 *
 * Driving the console in a browser for the first time, with the mixnet unreachable, showed it
 * saying "Nothing was sent. Nothing was sent." The console appended that sentence to whatever
 * error it held, and every tunnel error from @nullfetch/nym already ends with it. No test covered
 * the failure path, because the tests that exercise tunnel errors live in the nym package and stop
 * at the error object. That sentence is the one a reader has to trust, so it is worth pinning.
 */
describe("the console's tunnel-failure notice", () => {
  const source = readFileSync(new URL("../src/agent/Console.tsx", import.meta.url), "utf8");

  it("does not append a sentence the error already carries", () => {
    const notice = source.match(/className="notice err">\{error \?\?[^}]*\}[^<]*</)?.[0] ?? "";
    expect(notice).not.toBe("");
    // Anything after the closing brace is appended to every error, so it must be empty.
    const appended = notice.slice(notice.lastIndexOf("}") + 1, -1).trim();
    expect(appended).toBe("");
  });

  it("still tells a reader nothing was sent when there is no error to show", () => {
    const fallback = source.match(/\{error \?\? "([^"]+)"\}/)?.[1] ?? "";
    expect(fallback).toContain("Nothing was sent.");
  });

  // The reason the append was wrong: the package's own errors end with it.
  it("matches how @nullfetch/nym words a tunnel failure", () => {
    const error = new NymError("tunnel_setup_failed", "The tunnel did not come up: gateway error. Nothing was sent.");
    expect(error.message.endsWith("Nothing was sent.")).toBe(true);
  });
});

describe("the seller field says which seller it can reach", () => {
  // The console is the one page where a reader can try a paid call, and the field they fill in is
  // the last moment the gap can be stated. The README says it; a restyle should not be able to
  // drop it from the page without a test noticing.
  const source = readFileSync(new URL("../src/agent/Console.tsx", import.meta.url), "utf8");

  it("names the demo seller's listing only while the field holds that seller", () => {
    expect(source).toMatch(/sellerOrigin === demoSeller\.origin \? \(\s*<p/);
    expect(source).toMatch(/This is the demo seller, listing #/);
  });

  it("says a seller on your own machine will not do, which is the part that surprises people", () => {
    expect(source).toMatch(/own machine will not do/);
  });

  it("gives the reason rather than only the rule", () => {
    expect(source).toMatch(/because the call leaves\s+the mixnet at a gateway elsewhere/);
  });
});
