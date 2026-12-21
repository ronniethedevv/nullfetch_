import { describe, expect, it } from "vitest";
import { ALLOWED_METHODS, checkRpcBody } from "../src/jsonrpc.ts";

function body(payload: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(payload));
}

describe("what the demo seller forwards", () => {
  it("accepts a single allowed call", () => {
    const check = checkRpcBody(body({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }));

    expect(check).toEqual({ ok: true, method: "eth_blockNumber" });
  });

  // One price per HTTP request. A batch would serve many calls for one price and make the
  // published price a fiction.
  it("refuses a batch", () => {
    const check = checkRpcBody(body([{ jsonrpc: "2.0", id: 1, method: "eth_blockNumber" }]));

    expect(check.ok).toBe(false);
    expect(check.ok === false && check.code).toBe("batch_not_supported");
  });

  it("refuses a method it does not serve", () => {
    const check = checkRpcBody(body({ jsonrpc: "2.0", id: 1, method: "debug_traceBlockByNumber" }));

    expect(check.ok === false && check.code).toBe("method_not_allowed");
  });

  it("refuses a body that is not a JSON-RPC request", () => {
    expect(checkRpcBody(undefined).ok).toBe(false);
    expect(checkRpcBody(new Uint8Array()).ok).toBe(false);
    expect(checkRpcBody(new TextEncoder().encode("{")).ok).toBe(false);
    expect(checkRpcBody(body("eth_blockNumber")).ok).toBe(false);
    expect(checkRpcBody(body({ jsonrpc: "2.0", id: 1 })).ok).toBe(false);
    expect(checkRpcBody(body({ jsonrpc: "2.0", id: 1, method: "" })).ok).toBe(false);
  });

  it("serves only read-only methods", () => {
    expect(ALLOWED_METHODS.some((method) => method.startsWith("debug_"))).toBe(false);
    expect(ALLOWED_METHODS.includes("eth_sendRawTransaction")).toBe(false);
    expect(ALLOWED_METHODS.includes("eth_call")).toBe(true);
  });
});
