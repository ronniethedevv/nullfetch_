import { RelayerRequestFailedError } from "@zama-fhe/sdk";
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  HttpRequestError,
  TimeoutError,
  encodeErrorResult,
} from "viem";
import type { BaseError } from "viem";
import { describe, expect, it } from "vitest";
import { GateStartupError, oneLine } from "../src/errors.ts";
import { VAULT_ABI } from "../src/vault-abi.ts";
import { VAULT } from "./helpers.ts";

const ENDPOINT = "https://bsc-testnet.example.com/v1/the-sellers-key";
const INPUT = `0x${"ab".repeat(200)}` as const;

/** As `writeContract` and `readContract` throw it. */
function during(functionName: "settle", cause: BaseError): Error {
  return new ContractFunctionExecutionError(cause, {
    abi: VAULT_ABI,
    functionName,
    args: [7n, [18n], [INPUT], INPUT],
    contractAddress: VAULT,
  });
}

describe("an error in the seller's log", () => {
  it.each([
    [
      "an endpoint that has had enough",
      new HttpRequestError({ url: ENDPOINT, status: 429, body: { params: [INPUT] }, details: "Too Many Requests" }),
      "HTTP request failed. Status 429. Too Many Requests",
    ],
    [
      "one that does not answer",
      new TimeoutError({ url: ENDPOINT, body: { params: [INPUT] } }),
      "The request took too long to respond. The request timed out.",
    ],
    [
      "a refusal by the contract, with its own name for it",
      during(
        "settle",
        new ContractFunctionRevertedError({
          abi: VAULT_ABI,
          functionName: "settle",
          data: encodeErrorResult({ abi: VAULT_ABI, errorName: "SessionAlreadyClosed", args: [18n] }),
        }),
      ),
      'The contract function "settle" reverted. Error: SessionAlreadyClosed(uint256 sessionId) (18)',
    ],
    [
      "Zama's relayer",
      new RelayerRequestFailedError(
        "User decryption: Request timed out after 60000ms\nurl: https://relayer.testnet.zama.org/v2/user-decrypt\noperation: USER_DECRYPT\njobId: 1\nVersion: @fhevm/sdk@0.13.9",
      ),
      "User decryption: Request timed out after 60000ms",
    ],
    ["an address in the first line", new Error(`fetch failed: ${ENDPOINT}`), "fetch failed: bsc-testnet.example.com"],
    ["something that is no error", "0xkey", "unknown error"],
  ])("is one line for %s", (_, error, line) => {
    expect(oneLine(error)).toBe(line);
  });

  it("never has the endpoint's key or what was sent to it", () => {
    const failed = during("settle", new HttpRequestError({ url: ENDPOINT, status: 500, body: { params: [INPUT] } }));

    expect(failed.message).toContain("the-sellers-key");
    expect(oneLine(failed)).toBe("HTTP request failed. Status 500.");
  });

  it("leaves what a seller is told about their settings as it is", () => {
    const told = "API 7 is listed at https://gate.example.com/rpc, but NF_PUBLIC_ORIGIN is https://gate.example.com.";

    expect(oneLine(new GateStartupError(told))).toBe(told);
  });
});
