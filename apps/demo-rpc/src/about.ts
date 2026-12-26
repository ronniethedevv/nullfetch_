import { checkDescription, parseRoutes } from "@nullfetch/gate";
import { ALLOWED_METHODS } from "./jsonrpc.ts";

export const ROUTES: readonly string[] = ["POST /rpc"];

/** What to send for each method. Only `eth_maxPriorityFeePerGas` is not on it, and that takes nothing. */
export const DOCS_URL = "https://ethereum.org/developers/docs/apis/json-rpc/";

/** WBNB on BNB Smart Chain testnet: a contract that is always there to ask about. */
const WBNB = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd";

function call(description: string, method: string, params: unknown[], result: string) {
  return {
    description,
    request: "POST /rpc",
    body: { jsonrpc: "2.0", id: 1, method, params },
    answer: { jsonrpc: "2.0", id: 1, result },
  };
}

/** What the demo seller tells buyers. The answers are real ones. */
export const ABOUT = checkDescription(
  {
    description:
      "Read-only JSON-RPC for BNB Smart Chain testnet: balances, blocks, transactions, logs and contract reads.",
    limits: `One JSON-RPC call in each request, and no batches. It serves ${ALLOWED_METHODS.join(", ")}.`,
    examples: [
      call("The number of the newest block.", "eth_blockNumber", [], "0x8fb25ad"),
      call("The balance of an address, in wei.", "eth_getBalance", [WBNB, "latest"], "0x3ae0d28e18b1708c985d"),
      call(
        "One value read from a contract. This is how many decimals a token has.",
        "eth_call",
        [{ to: WBNB, data: "0x313ce567" }, "latest"],
        "0x0000000000000000000000000000000000000000000000000000000000000012",
      ),
    ],
  },
  parseRoutes(ROUTES),
);
