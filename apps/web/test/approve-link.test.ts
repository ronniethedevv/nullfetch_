import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentFromHash } from "../src/lib/approve-link.ts";
import { routeFromHash } from "../src/lib/route.ts";

const AGENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

describe("a link from an agent", () => {
  it("names the agent and opens the form that approves it", () => {
    const hash = `#/buyer?app=${AGENT}`;
    expect(agentFromHash(hash)).toBe(AGENT);
    expect(routeFromHash(hash)).toBe("buyer/approve");
    expect(agentFromHash(`#/buyer?app=${AGENT.toLowerCase()}`)).toBe(AGENT);
  });

  it("is not there on an ordinary visit", () => {
    for (const hash of ["", "#/buyer", "#/buyer?", "#/buyer?other=1"])
      expect(agentFromHash(hash), hash).toBeUndefined();
  });

  // A chat window can cut a link short or change a letter in it. Approving what is left would hand a
  // budget to a key that nobody has.
  it("is damaged when its address is, and says so", () => {
    const mistyped = AGENT.replace("C51812", "c51812");
    for (const app of ["", AGENT.slice(0, -1), `${AGENT}0`, mistyped, "me", `0x${"0".repeat(40)}`]) {
      expect(agentFromHash(`#/buyer?app=${app}`), app).toBe("damaged");
    }
  });
});

// Two permits asked for at once undo each other, so there is one way to ask and it queues.
it("asks the SDK for a permit in one place only", () => {
  const source = new URL("../src", import.meta.url).pathname;
  const users = readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path))
    .filter((path) => /import .*useGrantPermit/.test(readFileSync(join(source, path), "utf8")));
  expect(users).toEqual([join("hooks", "usePermit.ts")]);
});
