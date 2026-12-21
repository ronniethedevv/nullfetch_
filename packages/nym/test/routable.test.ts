import { describe, expect, it } from "vitest";
import { assertRoutable, destinationOf, isRoutable } from "../src/routable.ts";

describe("what may be routed", () => {
  it("accepts HTTPS on port 443", () => {
    expect(isRoutable("https://gate.example.com/rpc")).toBe(true);
    expect(isRoutable("https://gate.example.com:443/rpc")).toBe(true);
  });

  // Nym's exit policy accepts 443 for general hosts: another port is likely to be dropped at the
  // exit and look like a hung request.
  it("refuses another port", () => {
    expect(isRoutable("https://gate.example.com:8443/rpc")).toBe(false);
  });

  // Plain HTTP would be readable at the exit, which gives away in cleartext what the tunnel was
  // for.
  it("refuses plain HTTP, loopback included", () => {
    expect(isRoutable("http://gate.example.com/rpc")).toBe(false);
    expect(isRoutable("http://127.0.0.1:8787/rpc")).toBe(false);
  });

  it("refuses anything that is not a URL", () => {
    expect(isRoutable("gate.example.com")).toBe(false);
    expect(() => assertRoutable("gate.example.com")).toThrow(/absolute URL/);
  });

  it("carries host and port into an error, never the path", () => {
    try {
      assertRoutable("https://gate.example.com:8443/rpc?session=7");
      expect.unreachable("port 8443 is not routable");
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).not.toContain("session");
    }
  });

  it("names a destination as host and port", () => {
    expect(destinationOf("https://gate.example.com/rpc?session=7")).toBe("gate.example.com:443");
    expect(destinationOf("http://127.0.0.1:8787/rpc")).toBe("127.0.0.1:8787");
    expect(destinationOf("nonsense")).toBe("unknown");
  });
});
