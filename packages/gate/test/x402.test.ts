import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionFetch } from "@nullfetch/client";
import { x402Client } from "@x402/core/client";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from "@x402/core/http";
import type { PaymentRequirements } from "@x402/core/types";
import { resetAssetContractCache, toFacilitatorEvmSigner, x402ExactPermit2ProxyAddress } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { ExactEvmScheme as ExactEvmProcessor } from "@x402/evm/exact/facilitator";
import { wrapFetchWithPayment } from "@x402/fetch";
import { toHex, verifyTypedData } from "viem";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it } from "vitest";
import { createGate } from "../src/gate.ts";
import type { GateOptions } from "../src/gate.ts";
import { createSellerHandler } from "../src/server.ts";
import { MAX_PAYMENTS_AT_ONCE, createX402Door } from "../src/x402.ts";
import type { X402Options } from "../src/x402.ts";
import { API_ID, CHAIN_ID, PRICE, VAULT, fakeSource, makeClient, makeSession } from "./helpers.ts";

// Both ends here are x402's own published code. Only the chain under the seller's end is made up.

const TOKEN: Address = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";
const SELLER: Address = "0x3333333333333333333333333333333333333333";
const NETWORK = `eip155:${CHAIN_ID}` as const;
const TX: Hex = `0x${"ab".repeat(32)}`;

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

/** What the seller's end sees of the chain. */
function fakeChain() {
  const chain = {
    /** Whether the transfer would go through if it were sent now. */
    works: true,
    allowance: 10n ** 30n,
    receipt: async (): Promise<{ status: string }> => ({ status: "success" }),
    down: false,
    sent: [] as { functionName: string; args: readonly unknown[] }[],
  };
  const signer = toFacilitatorEvmSigner({
    address: SELLER,
    async readContract({ functionName }) {
      if (chain.down) throw new Error("fetch failed");
      if (functionName === "settle") {
        if (!chain.works) throw new Error("execution reverted");
        return undefined;
      }
      // What x402 asks to say why: is its contract there, and what does the payer have and allow.
      const word = (value: bigint) => ({ success: true, returnData: toHex(value, { size: 32 }) });
      return [word(1n), word(10n ** 30n), word(chain.allowance)];
    },
    verifyTypedData: (args) => verifyTypedData(args as Parameters<typeof verifyTypedData>[0]),
    async writeContract({ functionName, args }) {
      if (!chain.works) throw new Error("execution reverted");
      chain.sent.push({ functionName, args });
      return TX;
    },
    sendTransaction: async () => TX,
    waitForTransactionReceipt: () => chain.receipt() as never,
    async getCode({ address }) {
      if (chain.down) throw new Error("fetch failed");
      return address === TOKEN ? "0x6001" : "0x";
    },
  });
  return { chain, processor: new ExactEvmProcessor(signer) };
}

async function seller(given: { gate?: Partial<GateOptions>; door?: Partial<X402Options> | false } = {}) {
  let handler: ReturnType<typeof createSellerHandler> | undefined;
  const server = createServer((request, response) => handler?.(request, response));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const asked: { url: string; headers: Headers; body: unknown }[] = [];
  const api = { answer: async () => new Response("the weather", { headers: { "payment-response": "made up" } }) };
  const gate = await createGate({
    chainId: CHAIN_ID,
    vault: VAULT,
    apiId: API_ID,
    publicOrigin: url,
    upstreamUrl: "https://api.example.com",
    routes: ["* /v1/*", "GET /v1/report x5"],
    sessions: fakeSource([makeSession()]),
    statePath: join(await mkdtemp(join(tmpdir(), "nf-x402-")), "state.json"),
    fetch: (async (address: string, init: RequestInit) => {
      asked.push({ url: address, headers: new Headers(init.headers), body: init.body });
      return api.answer();
    }) as unknown as typeof globalThis.fetch,
    ...given.gate,
  });
  const { chain, processor } = fakeChain();
  const price = async () => PRICE;
  const door =
    given.door === false
      ? undefined
      : createX402Door({ gate, chainId: CHAIN_ID, token: TOKEN, payTo: SELLER, price, processor, ...given.door });
  handler = createSellerHandler({
    gate,
    address: { trustedHops: 0 },
    apiId: API_ID,
    chainId: CHAIN_ID,
    vault: VAULT,
    price,
    ...(door === undefined ? {} : { x402: door }),
  });
  return { url, gate, chain, asked, api };
}

const PAYER = privateKeyToAccount(generatePrivateKey());

/** An agent as x402's own guide sets one up, told to accept this token. */
function payer(fetchImpl: typeof globalThis.fetch = fetch) {
  const client = new x402Client()
    .register(NETWORK, new ExactEvmScheme(PAYER))
    .setSpendControls({ allowedAssets: [{ network: NETWORK, asset: TOKEN }] });
  return { client, fetch: wrapFetchWithPayment(fetchImpl, client) };
}

/** The payment header an agent would send for this address, so a test can send it as it likes. */
async function payFor(url: string, change: (offer: PaymentRequirements) => void = () => {}): Promise<string> {
  const required = decodePaymentRequiredHeader((await fetch(url)).headers.get("payment-required") ?? "");
  for (const offer of required.accepts) change(offer as PaymentRequirements);
  return encodePaymentSignatureHeader(await payer().client.createPaymentPayload(required));
}

const send = (url: string, payment: string) => fetch(url, { headers: { "payment-signature": payment } });

describe("an agent that pays with x402", () => {
  it("is served by a seller that takes it, and pays the seller the listed price", async () => {
    const { url, gate, chain, asked } = await seller();

    const response = await payer().fetch(`${url}/v1/weather?city=lagos`, { method: "POST", body: "{}" });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("the weather");
    expect(response.headers.get("x-nf-charged")).toBe("1");
    expect(decodePaymentResponseHeader(response.headers.get("payment-response") ?? "")).toMatchObject({
      success: true,
      transaction: TX,
      network: NETWORK,
      payer: PAYER.address,
    });
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]).toMatchObject({
      functionName: "settle",
      args: [{ permitted: { token: TOKEN, amount: PRICE } }, PAYER.address, { to: SELLER }, expect.any(String)],
    });
    // Once, with the body, and without the payment, which stays good until it is collected.
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe("https://api.example.com/v1/weather?city=lagos");
    expect(Buffer.from(asked[0]?.body as Uint8Array).toString()).toBe("{}");
    expect(asked[0]?.headers.has("payment-signature")).toBe(false);
    // Nothing of it touches the sessions.
    expect(gate.ledger.sessionIds()).toEqual([]);
  });

  it("pays more for a dearer route, and never less than the seller's minimum", async () => {
    const { url, chain } = await seller({ door: { minimum: 3_000n } });

    await payer().fetch(`${url}/v1/report`);
    await payer().fetch(`${url}/v1/weather`);

    const paid = chain.sent.map(({ args }) => (args[0] as { permitted: { amount: bigint } }).permitted.amount);
    expect(paid).toEqual([5_000n, 3_000n]);
  });

  it("tells the API who paid, when the seller asks for that", async () => {
    const { url, asked } = await seller({ gate: { identifyBuyer: true } });

    await payer().fetch(`${url}/v1/weather`);

    const payment = JSON.parse(Buffer.from(await payFor(`${url}/v1/weather`), "base64").toString());
    payment.payload.permit2Authorization.from = PAYER.address.toLowerCase();
    await send(`${url}/v1/weather`, Buffer.from(JSON.stringify(payment)).toString("base64"));

    expect(asked.map(({ headers }) => headers.get("x-nf-buyer"))).toEqual([PAYER.address, PAYER.address]);
    expect(asked[0]?.headers.has("x-nf-session")).toBe(false);
  });

  it("is told both ways to pay before it has paid", async () => {
    const { url } = await seller();

    const response = await fetch(`${url}/v1/weather`);

    expect(response.status).toBe(402);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(decodePaymentRequiredHeader(response.headers.get("payment-required") ?? "")).toEqual({
      x402Version: 2,
      error: "payment_required",
      resource: { url: `${url}/v1/weather` },
      accepts: [
        {
          scheme: "exact",
          network: NETWORK,
          amount: PRICE.toString(),
          asset: TOKEN,
          payTo: SELLER,
          maxTimeoutSeconds: 300,
          extra: { assetTransferMethod: "permit2" },
        },
      ],
    });
    expect(await response.json()).toMatchObject({
      error: "unknown_session",
      message: expect.stringMatching(/NullFetch session.*x402, in public/),
      prices: `${url}/nf/info`,
    });
    expect(await (await fetch(`${url}/nf/info`)).json()).toMatchObject({ takesX402: true });
  });

  // With an accent in it, because a header by itself carries plain ASCII only.
  it("reads what the API does beside its address, and pays as before", async () => {
    const description = "Weather for any city, São Paulo included.";
    const { url } = await seller({ door: { description } });

    const { headers } = await fetch(`${url}/v1/weather`);
    expect(decodePaymentRequiredHeader(headers.get("payment-required") ?? "").resource).toEqual({
      url: `${url}/v1/weather`,
      description,
    });
    expect((await payer().fetch(`${url}/v1/weather`)).status).toBe(200);
  });

  it("is not offered what is not for sale, or anything by a seller that takes only sessions", async () => {
    const open = await seller();
    const closed = await seller({ door: false });
    const payment = await payFor(`${open.url}/v1/weather`);

    for (const address of [`${open.url}/admin`, `${closed.url}/v1/weather`]) {
      const response = await fetch(address);
      expect(response.status, address).toBe(403);
      expect(response.headers.has("payment-required"), address).toBe(false);
    }
    expect((await send(`${open.url}/admin`, payment)).status).toBe(404);
    expect((await send(`${closed.url}/v1/weather`, payment)).status).toBe(403);
    expect([...open.asked, ...closed.asked]).toEqual([]);
  });
});

describe("what an x402 payment buys", () => {
  it("is nothing owed when the API fails", async () => {
    const { url, chain, api } = await seller();
    for (const status of [500, 401, 404]) {
      api.answer = async () => new Response("no", { status });
      const response = await payer().fetch(`${url}/v1/weather`);

      expect(response.status).toBe(status);
      expect(response.headers.get("x-nf-charged")).toBe("0");
      expect(response.headers.has("payment-response")).toBe(false);
    }
    api.answer = async () => {
      throw new Error("refused");
    };
    expect((await payer().fetch(`${url}/v1/weather`)).status).toBe(502);
    expect(chain.sent).toEqual([]);
  });

  it("is no answer when the payment cannot be collected after all", async () => {
    const { url, chain, api } = await seller();
    const payment = await payFor(`${url}/v1/weather`);
    api.answer = async () => {
      chain.works = false;
      return new Response("the weather");
    };

    const response = await send(`${url}/v1/weather`, payment);

    expect(response.status).toBe(402);
    expect(await response.text()).not.toContain("the weather");
    expect(response.headers.has("payment-required")).toBe(true);
  });

  it("is no answer when the transaction fails on chain", async () => {
    const { url, chain } = await seller();
    chain.receipt = async () => ({ status: "reverted" });

    const response = await send(`${url}/v1/weather`, await payFor(`${url}/v1/weather`));

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/transaction_failed$/) });
  });

  it("is one answer, however many times and however close together it is sent", async () => {
    const { url, chain, asked } = await seller();
    const payment = await payFor(`${url}/v1/weather`);

    const answers = await Promise.all(Array.from({ length: 5 }, () => send(`${url}/v1/weather`, payment)));
    answers.push(await send(`${url}/v1/weather`, payment));

    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    expect(asked).toHaveLength(1);
    expect(chain.sent).toHaveLength(1);
  });

  // x402's code takes an unconfirmed payment that is sent again as the same one succeeding.
  it("is one answer when it was sent and has not been seen to land", async () => {
    const unconfirmed: string[] = [];
    const { url, chain, asked } = await seller({ door: { onUnconfirmed: (hash) => void unconfirmed.push(hash) } });
    const payment = await payFor(`${url}/v1/weather`);
    chain.receipt = async () => {
      throw new Error("timed out");
    };

    const first = await send(`${url}/v1/weather`, payment);
    chain.receipt = async () => ({ status: "success" });
    const again = await send(`${url}/v1/weather`, payment);

    expect(await first.text()).toBe("the weather");
    expect(decodePaymentResponseHeader(first.headers.get("payment-response") ?? "")).toMatchObject({
      success: false,
      errorReason: "settlement_pending",
      transaction: TX,
    });
    expect(unconfirmed).toEqual([TX]);
    expect(again.status).toBe(409);
    expect(asked).toHaveLength(1);
  });

  it("is refused before the API is called when it is not the payment asked for", async () => {
    const { url, chain, asked } = await seller();
    const page = `${url}/v1/weather`;
    const altered: [string, (offer: PaymentRequirements) => void][] = [
      ["a smaller amount", (offer) => void (offer.amount = "1")],
      ["another recipient", (offer) => void (offer.payTo = PAYER.address)],
    ];
    for (const [name, change] of altered) {
      const response = await send(page, await payFor(page, change));
      expect(response.status, name).toBe(402);
      expect(response.headers.has("payment-required"), name).toBe(true);
    }
    for (const junk of ["x", "e30=", Buffer.from('{"x402Version":2,"accepted":{},"payload":{}}').toString("base64")]) {
      expect((await send(page, junk)).status, junk).toBe(402);
    }
    // Signed by someone who is not the payer it names.
    const payment = JSON.parse(Buffer.from(await payFor(page), "base64").toString());
    payment.payload.permit2Authorization.from = SELLER;
    expect((await send(page, Buffer.from(JSON.stringify(payment)).toString("base64"))).status).toBe(402);

    expect(asked).toEqual([]);
    expect(chain.sent).toEqual([]);
  });

  it("is refused in the words x402 has for a wallet that has not allowed the transfer", async () => {
    const { url, chain, asked } = await seller();
    chain.works = false;
    chain.allowance = 0n;

    const response = await send(`${url}/v1/weather`, await payFor(`${url}/v1/weather`));

    expect(response.status).toBe(412);
    expect(await response.json()).toEqual({ error: "permit2_allowance_required" });
    expect(asked).toEqual([]);
  });

  it("is not taken while the chain cannot be read", async () => {
    const source = { ...fakeSource([makeSession()]), lastBlock: 0, lastBlockTime: () => 0 };
    const behind = await seller({ gate: { sessions: source } });
    const unread = await seller();
    unread.chain.down = true;
    resetAssetContractCache();

    for (const { url, asked } of [behind, unread]) {
      const response = await send(`${url}/v1/weather`, await payFor(`${url}/v1/weather`));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "chain_unavailable" });
      expect(asked).toEqual([]);
    }
  });

  it("waits its turn when many arrive, so checking them cannot use up the seller's endpoint", async () => {
    const { url, api } = await seller();
    const payments = await Promise.all(
      Array.from({ length: MAX_PAYMENTS_AT_ONCE + 2 }, () => payFor(`${url}/v1/weather`)),
    );
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    api.answer = async () => {
      await held;
      return new Response("the weather");
    };

    const answers = payments.map((payment) => send(`${url}/v1/weather`, payment));
    const refused = await Promise.any([
      Promise.all(answers).then(() => []),
      new Promise<number[]>((resolve) => {
        const early: number[] = [];
        for (const answer of answers) void answer.then(({ status }) => early.push(status) === 2 && resolve(early));
      }),
    ]);
    finish();

    expect(refused).toEqual([503, 503]);
    const served = (await Promise.all(answers)).filter(({ status }) => status === 200);
    expect(served).toHaveLength(MAX_PAYMENTS_AT_ONCE);
  });
});

describe("an x402 agent with a session at one seller", () => {
  const now = () => Math.floor(Date.now() / 1000);

  it("pays that one from the session and the rest with x402", async () => {
    const [own, other] = [await seller(), await seller()];
    const agent = payer(sessionFetch(makeClient({ now, origin: own.url })));

    const private_ = await agent.fetch(`${own.url}/v1/weather`, { method: "POST", body: "{}" });
    const public_ = await agent.fetch(`${other.url}/v1/weather`);

    expect([await private_.text(), await public_.text()]).toEqual(["the weather", "the weather"]);
    expect(own.chain.sent).toEqual([]);
    expect(own.gate.ledger.usageOf(7n).unsettled).toBe(PRICE);
    expect(other.chain.sent).toHaveLength(1);
  });

  // The x402 wrapper answers a 402 by paying from the wallet, in public.
  it("does not start paying in public when the session has run out", async () => {
    const { url, chain, asked } = await seller({
      gate: { sessions: fakeSource([makeSession({ setAside: PRICE })]) },
    });
    const agent = payer(sessionFetch(makeClient({ now, origin: url })));

    expect((await agent.fetch(`${url}/v1/weather`)).status).toBe(200);
    await expect(agent.fetch(`${url}/v1/weather`)).rejects.toMatchObject({ code: "budget_spent" });

    expect(asked).toHaveLength(1);
    expect(chain.sent).toEqual([]);
  });
});

it("knows x402's contract by the address it has on BNB Smart Chain testnet", () => {
  expect(x402ExactPermit2ProxyAddress).toBe("0x402085c248EeA27D92E8b30b2C58ed07f9E20001");
});
