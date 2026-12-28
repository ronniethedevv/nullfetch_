import { describe, expect, it } from "vitest";
import type { Call } from "../src/helper.ts";
import { createReport } from "../src/report.ts";

const call = (units: Call["units"], more: Partial<Call> = {}): Call => ({
  method: "GET",
  path: "/v1/a",
  status: 200,
  units,
  ...more,
});

describe("what the helper prints for each call", () => {
  it("adds up what the seller said they cost", () => {
    const report = createReport(1_000n);

    expect(report(call(1))).toBe("200  x1       GET /v1/a  (0.001 cUSDC so far)\n");
    expect(report(call(5))).toBe("200  x5       GET /v1/a  (0.006 cUSDC so far)\n");
    expect(report(call(0, { status: 404 }))).toBe("404  free     GET /v1/a\n");
    expect(report(call("refused", { status: 402 }))).toBe("402  refused  GET /v1/a\n");
    expect(report(call(1))).toBe("200  x1       GET /v1/a  (0.007 cUSDC so far)\n");
  });

  it("marks a call that may have been charged, and leaves it out of the total", () => {
    const report = createReport(1_000n);
    report(call(1));

    expect(report(call("unclear", { status: undefined }))).toBe("---  unclear  GET /v1/a  (may have been charged)\n");
    expect(report(call("unclear", { status: 504 }))).toBe("504  unclear  GET /v1/a  (may have been charged)\n");
    expect(report(call(1))).toContain("(0.002 cUSDC so far)");
  });

  it("shows a call that found no way through the mixnet", () => {
    const report = createReport(1_000n);
    expect(report(call("unsent", { status: undefined }))).toBe(
      "---  unsent   GET /v1/a  (no way through the mixnet, not sent)\n",
    );
  });

  it("shows a call that a limit held back", () => {
    const report = createReport(1_000n);
    expect(report(call("held", { status: undefined }))).toBe("---  held     GET /v1/a  (over a limit, not sent)\n");
    expect(report(call(1))).toContain("(0.001 cUSDC so far)");
  });

  it("counts in the listing's price when it does not know what that is", () => {
    const report = createReport(undefined);
    report(call(1));

    expect(report(call(3))).toBe("200  x3       GET /v1/a  (x4 so far)\n");
  });

  it("does not hand a terminal what a path hides", () => {
    expect(createReport(undefined)(call(0, { path: "/v1/\u001b[2Ja" }))).toBe("200  free     GET /v1/[2Ja\n");
  });
});
