import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  SettleResponse,
  VerifyResponse,
} from "@x402/core/types";
import { getAddress, isAddress } from "viem";
import type { Address } from "viem";
import { GateRejection } from "./errors.ts";
import type { Gate, PricedCall } from "./gate.ts";
import type { IncomingRequest } from "./verify.ts";

/** The header a paid x402 request carries. */
export const PAYMENT_HEADER = "payment-signature";

/** How long the payer's signature has to be good for: the API's answer has to come before it is collected. */
const MAX_TIMEOUT_SECONDS = 300;

/**
 * Payments being worked on at once.
 *
 * Checking one takes several reads of the chain, and anyone can send one that has to be checked. Without a limit a
 * stranger could use up what the seller's endpoint allows, and the sessions would stop with it.
 */
export const MAX_PAYMENTS_AT_ONCE = 8;

/** x402's own code for one way of paying. `ExactEvmScheme` from `@x402/evm` is one. */
export interface PaymentProcessor {
  verify(payment: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payment: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
}

export interface X402Options {
  gate: Gate;
  chainId: number;
  /** An ERC-20 with the listing's decimals: the one the confidential token wraps. */
  token: Address;
  payTo: Address;
  /** The listing's price now, in token base units. */
  price: () => Promise<bigint>;
  /** The least a call costs here, whatever its price. Every payment is a transaction, and the seller pays the gas. */
  minimum?: bigint;
  /** What the API does, in the seller's words, for a caller that knows only its address. */
  description?: string;
  processor: PaymentProcessor;
  /** A payment was sent and has not been seen to land. */
  onUnconfirmed?: (transaction: string) => void;
  /** Unix seconds. */
  now?: () => number;
}

/** Takes ordinary x402 payments, one for each call and in public, beside the gate's sessions. */
export interface X402Door {
  /** The 402 for a call nobody has paid for. Undefined when the call is not for sale. */
  ask(request: Pick<IncomingRequest, "method" | "target">, error?: string): Promise<Headers | undefined>;
  /** Checks the payment, sends the call on, and hands over the answer once the payment has been collected. */
  handle(request: IncomingRequest, payment: string): Promise<Response>;
}

/**
 * The order is: check, call the API, collect, answer. A call that the API failed costs nothing, because it is never
 * collected, and an answer is only handed over once it has been.
 */
export function createX402Door(options: X402Options): X402Door {
  const { gate, processor } = options;
  const minimum = options.minimum ?? 0n;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  /** Payments being worked on, and those that have bought an answer, until they run out. */
  const taken = new Map<string, number>();
  let busy = 0;

  async function requirementsFor({ units }: PricedCall): Promise<PaymentRequirements> {
    const listed = (await options.price()) * units;
    return {
      scheme: "exact",
      network: `eip155:${options.chainId}`,
      amount: (listed > minimum ? listed : minimum).toString(10),
      asset: options.token,
      payTo: options.payTo,
      maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
      extra: { assetTransferMethod: "permit2" },
    };
  }

  function headersFor(call: PricedCall, requirements: PaymentRequirements, error: string): Headers {
    const required: PaymentRequired = {
      x402Version: 2,
      error,
      resource: {
        url: `${gate.terms.origin}${call.path}`,
        ...(options.description === undefined ? {} : { description: options.description }),
      },
      accepts: [requirements],
    };
    return new Headers({
      "payment-required": encodePaymentRequiredHeader(required),
      "cache-control": "no-store",
    });
  }

  function refuse(call: PricedCall, requirements: PaymentRequirements, error: string): Response {
    // The one refusal that paying again cannot get past. x402's own servers answer it with this status.
    const status = error === "permit2_allowance_required" ? 412 : 402;
    return Response.json({ error }, { status, headers: headersFor(call, requirements, error) });
  }

  return {
    async ask(request, error = "payment_required") {
      const call = gate.price(request);
      return call === undefined ? undefined : headersFor(call, await requirementsFor(call), error);
    },

    async handle(request, header) {
      const call = gate.price(request);
      if (call === undefined) throw new GateRejection("route_not_served");
      const requirements = await requirementsFor(call);
      const read = readPayment(header, requirements);
      if (read === undefined) return refuse(call, requirements, "invalid_payload");
      const { payment, payer, deadline, key } = read;

      for (const [old, until] of taken) if (until < now()) taken.delete(old);
      if (taken.has(key)) throw new GateRejection("replay");
      if (busy >= MAX_PAYMENTS_AT_ONCE) return Response.json({ error: "busy" }, { status: 503 });
      busy += 1;
      taken.set(key, Number.POSITIVE_INFINITY);
      let bought = false;
      try {
        await gate.assertChainInView();
        const checked = await processor.verify(payment, requirements).catch(cannotTell);
        if (!checked.isValid) return refuse(call, requirements, checked.invalidReason ?? "invalid_payment");

        const { answer, charged } = await gate.forward(request, call, { buyer: payer });
        // The API has no say in whether the gate was paid.
        answer.headers.delete("payment-response");
        if (!charged) return answer;

        const settled = await processor
          .settle(payment, requirements)
          .catch(cannotTell)
          .catch(async (error) => {
            await discard(answer);
            throw error;
          });
        // Sent, and no word of it yet. It will most likely land, and then the buyer has paid. Its answer is worth
        // less than the buyer's trust, so the seller carries this one.
        const unconfirmed =
          !settled.success && settled.errorReason === "settlement_pending" && settled.transaction !== "";
        if (!settled.success && !unconfirmed) {
          await discard(answer);
          return refuse(call, requirements, settled.errorReason ?? "settlement_failed");
        }
        if (unconfirmed) options.onUnconfirmed?.(settled.transaction);
        bought = true;
        answer.headers.set("payment-response", encodePaymentResponseHeader(settled));
        return answer;
      } finally {
        busy -= 1;
        // Kept until it runs out. x402's code takes an unconfirmed payment that comes back as the same one paying
        // again, and it would buy a second answer.
        if (bought) taken.set(key, deadline);
        else taken.delete(key);
      }
    },
  };
}

/** x402's code answers what is wrong with a payment. What it throws is a chain that could not be read. */
function cannotTell(): never {
  throw new GateRejection("chain_unavailable");
}

async function discard(answer: Response): Promise<void> {
  await answer.body?.cancel().catch(() => {});
}

interface ReadPayment {
  /** Only what is checked. Extensions could ask the gate to send more than the payment itself. */
  payment: PaymentPayload;
  payer: Address;
  deadline: number;
  /** The same for every spelling of the same payment. */
  key: string;
}

function readPayment(header: string, requirements: PaymentRequirements): ReadPayment | undefined {
  try {
    const { x402Version, accepted, payload } = decodePaymentSignatureHeader(header);
    if (x402Version !== 2 || accepted.scheme !== "exact" || accepted.network !== requirements.network) return undefined;
    const { signature, permit2Authorization } = payload as {
      signature: string;
      permit2Authorization: { from: string; nonce: string; deadline: string };
    };
    const { from, nonce, deadline } = permit2Authorization;
    if (!isAddress(from, { strict: false })) return undefined;
    return {
      payment: { x402Version, accepted: requirements, payload: { signature, permit2Authorization } },
      // In one spelling, as a session has it, for an API that keeps its buyers apart by address.
      payer: getAddress(from),
      deadline: Number(BigInt(deadline)),
      key: `${from.toLowerCase()}:${BigInt(nonce)}`,
    };
  } catch {
    return undefined;
  }
}
