// The whole NullFetch loop against live BNB Smart Chain testnet, chain 97.
//
// What it does, in order: registers the demo API, mints test USDC from USDCMock, wraps it into
// cUSDC, deposits into the vault, opens a session with an encrypted cap, starts the demo seller,
// makes signed calls through @nullfetch/client until the gate refuses on allowance, waits for the
// seller's own settlement loop to settle a batch, then withdraws as the buyer and as the seller.
// Every transaction hash is printed and written to the report file.
//
// It is deliberately not part of CI: it spends real testnet gas and depends on the Zama relayer.
//
// Secrets. Every key comes from the environment and nothing is ever passed on a command line,
// which is world-readable in /proc. The session key is generated here, held in memory, handed to
// the client in-process and to the demo seller's child process through its environment, and never
// printed, logged or written to the report. The buyer's transport key derivation secret is random
// per run rather than read from the gate's, because the buyer and the settler are different
// parties and a one-shot script has nothing to persist.
//
// Actors, given two funded testnet wallets:
//   buyer           DEPLOYER_PRIVATE_KEY. Mints, wraps, deposits, opens the session, withdraws.
//   seller, settler SETTLER_PRIVATE_KEY. Owns the API, runs the gate, settles, withdraws revenue.
// A seller who runs their own gate is a real configuration, and it keeps the two withdrawals at
// the end genuinely separate addresses.
//
// What one run cannot do. `closeSession` needs `block.timestamp > end + GRACE`, and MIN_DURATION
// and GRACE are two hours each, so the earliest a session can close is about four hours after it
// opens. The buyer's `withdraw()` here therefore returns the free balance (deposit minus the
// set-aside) and not the unspent part of the set-aside. Run `--finish <sessionId>` once the window
// has passed to revoke, close and withdraw the rest.
//
// Usage: npm run smoke:testnet
//        npm run smoke:testnet -- --agent          the agent demo makes the paid calls
//        npm run smoke:testnet -- --api            the general gate, in front of an API with routes and a key,
//                                                  called by plain requests through apps/helper
//        npm run smoke:testnet -- --calls 8 --port 8788
//        npm run smoke:testnet -- --finish 1       revoke, close and withdraw the rest

import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable } from "node:stream";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHARGED_HEADER, createNullFetchClient } from "@nullfetch/client";
import { VAULT_ABI } from "@nullfetch/gate";
import { ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet as bscTestnetFhe, node as nodeRelayer } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { createPublicClient, createWalletClient, http, parseEventLogs } from "viem";
import type { Address, Hex, Log, PublicClient, TransactionReceipt, WalletClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHAIN_ID = 97;
const SELLER_ENTRY = join(ROOT, "apps", "demo-rpc", "src", "cli.ts");
const GATE_ENTRY = join(ROOT, "packages", "gate", "src", "cli.ts");
const HELPER_ENTRY = join(ROOT, "apps", "helper", "src", "cli.ts");

/** Six decimals, as both USDCMock and cUSDCMock report (R3). */
const UNIT = 1_000_000n;

// ---------------------------------------------------------------- the plan

interface Plan {
  /** Test USDC to mint, in base units. */
  mint: bigint;
  /** How much of it to wrap into cUSDC. */
  wrap: bigint;
  /** How much cUSDC to move into the vault. */
  deposit: bigint;
  /** The API's public per-call price. */
  price: bigint;
  /** The session's encrypted cap. */
  cap: bigint;
  /** How many calls to attempt. Past `cap / price` the gate must refuse. */
  calls: number;
  port: number;
  /** Milliseconds between settlement attempts in the child seller. */
  settleIntervalMs: number;
  /** How long to wait for a `Settled` event naming our session. */
  settleTimeoutMs: number;
  report: string;
  /** Let apps/agent-demo make the paid calls, over `--route direct`, instead of this process. */
  agent: boolean;
  /** Run the general gate in front of a small API of this script's own, not the demo seller. */
  api: boolean;
  /** How long the agent child may run before it is killed and the run fails. */
  agentTimeoutMs: number;
  finish?: bigint;
}

function plan(argv: readonly string[]): Plan {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined || !token.startsWith("--")) continue;
    const next = argv[index + 1];
    flags.set(token.slice(2), next === undefined || next.startsWith("--") ? "true" : next);
  }

  const number = (name: string, fallback: number): number => {
    const raw = flags.get(name);
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw)) throw new Error(`--${name} takes a whole number.`);
    return Number.parseInt(raw, 10);
  };
  const units = (name: string, fallback: bigint): bigint => {
    const raw = flags.get(name);
    if (raw === undefined) return fallback;
    if (!/^\d+$/.test(raw)) throw new Error(`--${name} takes a whole number of base units.`);
    return BigInt(raw);
  };

  const price = units("price", 1_000n);
  // Five calls' worth, so the sixth is the one the gate refuses and the run proves the cap binds.
  const cap = units("cap", price * 5n);

  const result: Plan = {
    mint: units("mint", 25n * UNIT),
    wrap: units("wrap", 10n * UNIT),
    deposit: units("deposit", UNIT),
    price,
    cap,
    calls: number("calls", Number(cap / price) + 1),
    port: number("port", 8787),
    settleIntervalMs: number("settle-interval", 20_000),
    settleTimeoutMs: number("settle-timeout", 240_000),
    report: flags.get("report") ?? join(ROOT, "smoke-report.json"),
    agent: flags.get("agent") === "true",
    api: flags.get("api") === "true",
    agentTimeoutMs: number("agent-timeout", 300_000),
  };

  // The agent demo speaks JSON-RPC, so it has nothing to say to a REST API.
  if (result.agent && result.api) throw new Error("--agent and --api are two different runs. Pick one.");

  const finish = flags.get("finish");
  if (finish !== undefined) {
    if (!/^\d+$/.test(finish)) throw new Error("--finish takes a session id.");
    result.finish = BigInt(finish);
    // Its own file unless one was asked for. The main run's report is the only record of those
    // nine hashes, and a finishing run writes four fields; it must not land on top of them.
    if (flags.get("report") === undefined) {
      result.report = join(ROOT, `smoke-report-finish-${finish}.json`);
    }
  }
  return result;
}

// ------------------------------------------------------------ the recorder

interface Step {
  step: string;
  hash: Hex;
  block: string;
  gasUsed: string;
  by: string;
}

/** Every transaction this run sent, in order, with the receipt's own block and gas. */
class Ledger {
  private readonly steps: Step[] = [];

  public record(step: string, by: string, hash: Hex, block: bigint, gasUsed: bigint): void {
    this.steps.push({ step, hash, block: block.toString(10), gasUsed: gasUsed.toString(10), by });
    console.log(`  ${step}: ${hash} (block ${block}, gas ${gasUsed})`);
  }

  public all(): readonly Step[] {
    return this.steps;
  }
}

// ------------------------------------------------------------------- ABIs

/** USDCMock. `mint` is public and takes no role (R3). */
const USDC_ABI = [
  {
    type: "function",
    name: "mint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/** The slice of cUSDCMock this script touches: the public wrap in, and the deposit callback out. */
const CUSDC_ABI = [
  {
    type: "function",
    name: "wrap",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "confidentialBalanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "confidentialTransferAndCall",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "encryptedAmount", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
      { name: "data", type: "bytes" },
    ],
    outputs: [{ name: "transferred", type: "bytes32" }],
  },
] as const;

// ------------------------------------------------------------------ set-up

interface Deployment {
  vault: Address;
  token: Address;
  underlying: Address;
  deploymentBlock: bigint;
  explorer: string;
}

function deployment(): Deployment {
  const path = join(ROOT, "deployments.json");
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const entry = (parsed as Record<string, Record<string, unknown>>)[String(CHAIN_ID)];
  if (entry === undefined) throw new Error(`deployments.json has no entry for chain ${CHAIN_ID}.`);

  const address = (key: string): Address => {
    const value = entry[key];
    if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
      throw new Error(`deployments.json has no ${key} for chain ${CHAIN_ID}. Deploy first.`);
    }
    return value as Address;
  };

  const block = entry.deploymentBlock;
  if (typeof block !== "number") throw new Error("deployments.json records no deployment block.");

  return {
    vault: address("vault"),
    token: address("token"),
    underlying: address("underlying"),
    deploymentBlock: BigInt(block),
    explorer: typeof entry.explorer === "string" ? entry.explorer : "",
  };
}

/**
 * Takes the RPC endpoint out of text on its way to a terminal.
 *
 * `.env.example` says that endpoint can carry an API key in its path, and viem puts the URL it
 * called into the message of every transport error, which this script prints. viem's own redaction
 * covers basic-auth credentials and a `?token=` query, not a key in a path segment, so the run
 * does it itself, for its own errors and for whatever the children forward.
 */
function redact(text: string): string {
  const url = process.env.BNB_SMART_CHAIN_TESTNET_RPC_URL?.trim();
  if (url === undefined || url.length === 0) return text;
  const bare = url.replace(/\/+$/, "");
  let out = text;
  for (const variant of new Set([url, bare, `${bare}/`])) {
    out = out.split(variant).join("<rpc url>");
  }
  return out;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set. See .env.example for every name a testnet run reads.`);
  }
  return value;
}

function privateKey(name: string): Hex {
  const value = required(name);
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${name} must be a 32-byte hex key beginning 0x.`);
  return value as Hex;
}

/**
 * An SDK instance for one party.
 *
 * The permit names only the vault. A permit that names no contracts is valid for every contract,
 * so naming one bounds what the transport key can read if the process is compromised.
 */
function sdkFor(publicClient: PublicClient, walletClient: WalletClient): ZamaSDK {
  const config = createConfig({
    chains: [bscTestnetFhe],
    relayers: { [bscTestnetFhe.id]: nodeRelayer({ timeout: 60_000 }) },
    publicClient,
    walletClient,
    permitTTL: 1,
  });
  // Random per run: this is the buyer's own transport key, not the gate's, and nothing here
  // outlives the process.
  return new ZamaSDK(config, { transportKeyPairDerivationSecret: randomBytes(32).toString("hex") });
}

// ------------------------------------------------------------------- waits

async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined) return found;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

// -------------------------------------------------------------------- main

/**
 * Whether the web app may fetch the key it encrypts with.
 *
 * Zama's relayer says where that key is, and the app's content security policy has to name the host.
 * Nothing else in this script would notice if it did not: Node has no such policy, so deposits work
 * from here and fail for everyone in a browser.
 */
async function checkWebPolicy(): Promise<void> {
  const answer = await fetch("https://relayer.testnet.zama.org/v2/keyurl");
  const hosts = new Set((await answer.text()).match(/https:\/\/[^/"]+/g) ?? []);
  if (hosts.size === 0) throw new Error("The relayer did not say where the encryption key is.");
  const config = readFileSync(join(ROOT, "apps", "web", "vercel.json"), "utf8");
  for (const host of hosts) {
    if (!config.includes(` ${host} `)) {
      throw new Error(`The web app cannot encrypt: ${host} is not in apps/web/src/config/csp.ts and vercel.json.`);
    }
  }
}

async function main(): Promise<void> {
  const options = plan(process.argv.slice(2));
  const rpcUrl = required("BNB_SMART_CHAIN_TESTNET_RPC_URL");
  const buyerKey = privateKey("DEPLOYER_PRIVATE_KEY");
  const sellerKey = privateKey("SETTLER_PRIVATE_KEY");
  required("TRANSPORT_KEY_DERIVATION_SECRET");
  const addresses = deployment();

  const transport = http(rpcUrl);
  const publicClient = createPublicClient({ chain: bscTestnet, transport });
  const buyer = privateKeyToAccount(buyerKey);
  const seller = privateKeyToAccount(sellerKey);
  const buyerWallet = createWalletClient({ account: buyer, chain: bscTestnet, transport });
  const sellerWallet = createWalletClient({ account: seller, chain: bscTestnet, transport });

  const chainId = await publicClient.getChainId();
  if (chainId !== CHAIN_ID) throw new Error(`Connected to chain ${chainId}, not ${CHAIN_ID}.`);

  console.log(`chain ${chainId}, vault ${addresses.vault}`);
  console.log(`buyer ${buyer.address}`);
  console.log(`seller and settler ${seller.address}`);
  await checkWebPolicy();

  const ledger = new Ledger();

  const send: Send = async (step, by, request) => {
    const wallet = by === "buyer" ? buyerWallet : sellerWallet;
    const hash = await wallet.writeContract(request);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${step} reverted: ${hash}`);
    ledger.record(step, by, hash, receipt.blockNumber, receipt.gasUsed);
    return receipt;
  };

  if (options.finish !== undefined) {
    await finish(options.finish, { publicClient, addresses, send, ledger, report: options.report });
    return;
  }

  // -- 1. the seller registers the API -------------------------------------

  console.log("\n1. register the API");
  const origin = `http://127.0.0.1:${options.port}`;
  const registered = await send("registerApi", "seller", {
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "registerApi",
    args: options.api
      ? ["NullFetch smoke API", origin, options.price, seller.address]
      : ["NullFetch demo RPC", `${origin}/rpc`, options.price, seller.address],
    account: seller,
    chain: bscTestnet,
  });
  const apiId = apiIdFrom(registered.logs);
  console.log(`  apiId ${apiId}, price ${options.price} base units a call`);

  // -- 2. the buyer mints test USDC ----------------------------------------

  console.log("\n2. mint test USDC");
  await send("mint", "buyer", {
    address: addresses.underlying,
    abi: USDC_ABI,
    functionName: "mint",
    args: [buyer.address, options.mint],
    account: buyer,
    chain: bscTestnet,
  });

  // -- 3. wrap it into cUSDC (public amounts, both legs) --------------------

  console.log("\n3. wrap into cUSDC");
  await send("approve", "buyer", {
    address: addresses.underlying,
    abi: USDC_ABI,
    functionName: "approve",
    args: [addresses.token, options.wrap],
    account: buyer,
    chain: bscTestnet,
  });
  await send("wrap", "buyer", {
    address: addresses.token,
    abi: CUSDC_ABI,
    functionName: "wrap",
    args: [buyer.address, options.wrap],
    account: buyer,
    chain: bscTestnet,
  });

  // -- 4. deposit into the vault through the receiver hook -----------------

  console.log("\n4. deposit into the vault");
  const buyerSdk = sdkFor(publicClient, buyerWallet);
  // Read before, because a vault that already holds something for this buyer is a normal state:
  // an earlier run that stopped before its withdrawal leaves exactly that, and an absolute
  // assertion would then fail on a deposit that worked.
  const vaultBefore = await vaultBalance(publicClient, buyerSdk, addresses.vault, buyer.address);
  // Encrypted for the token, because the token is what imports it with `fromExternal`; the vault
  // only ever sees the handle the hook hands it.
  const depositInput = await buyerSdk.encrypt({
    values: [{ value: options.deposit, type: "euint64" }],
    contractAddress: addresses.token,
    userAddress: buyer.address,
  });
  const encryptedDeposit = depositInput.encryptedValues[0];
  if (encryptedDeposit === undefined) throw new Error("The relayer returned no encrypted deposit amount.");
  await send("deposit", "buyer", {
    address: addresses.token,
    abi: CUSDC_ABI,
    functionName: "confidentialTransferAndCall",
    args: [addresses.vault, encryptedDeposit as Hex, depositInput.inputProof, "0x"],
    account: buyer,
    chain: bscTestnet,
  });

  const balance = await vaultBalance(publicClient, buyerSdk, addresses.vault, buyer.address);
  const credited = balance - vaultBefore;
  console.log(`  the buyer's vault balance decrypts to ${balance}, up ${credited} on this deposit`);
  if (credited !== options.deposit) {
    throw new Error(`The deposit credited ${credited}, not ${options.deposit}. An ERC-7984 transfer the sender
      cannot pay moves an encrypted zero rather than reverting, so check the wrap landed.`);
  }

  // -- 5. the buyer opens a session ----------------------------------------

  console.log("\n5. open a session");
  const sessionKey = generatePrivateKey();
  const sessionAccount = privateKeyToAccount(sessionKey);
  const latest = await publicClient.getBlock();
  const minDuration = await publicClient.readContract({
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "MIN_DURATION",
  });
  // Ten minutes of slack: the guard is against `block.timestamp` at execution, which is later
  // than the block read here, so the margin has to be added rather than subtracted.
  const expiresAt = latest.timestamp + BigInt(minDuration) + 600n;
  const capInput = await buyerSdk.encrypt({
    // The cap twice: no daily limit.
    values: [
      { value: options.cap, type: "euint64" },
      { value: options.cap, type: "euint64" },
    ],
    contractAddress: addresses.vault,
    userAddress: buyer.address,
  });
  const [encryptedCap, encryptedDaily] = capInput.encryptedValues;
  if (encryptedCap === undefined || encryptedDaily === undefined) {
    throw new Error("The relayer returned no encrypted cap.");
  }
  const opened = await send("openSession", "buyer", {
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "openSession",
    args: [apiId, sessionAccount.address, encryptedCap as Hex, encryptedDaily as Hex, capInput.inputProof, expiresAt],
    account: buyer,
    chain: bscTestnet,
  });
  const sessionId = sessionIdFrom(opened.logs);
  console.log(`  sessionId ${sessionId}, session key ${sessionAccount.address}, expires at ${expiresAt}`);

  const session = await publicClient.readContract({
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "getSession",
    args: [sessionId],
  });
  const setAside = await decryptOne(buyerSdk, (session as { setAside: Hex }).setAside, addresses.vault);
  const expectedSetAside = options.cap < options.deposit ? options.cap : options.deposit;
  console.log(`  set-aside decrypts to ${setAside}, expected min(cap, balance) = ${expectedSetAside}`);
  if (setAside !== expectedSetAside) throw new Error(`I3: the set-aside is ${setAside}, not ${expectedSetAside}.`);

  // -- 6. start the demo seller --------------------------------------------

  console.log(options.api ? "\n6. start the gate in front of an API" : "\n6. start the demo seller");
  const api = options.api ? await startApi() : undefined;
  const child = startSeller({
    ...(api === undefined ? {} : { api }),
    apiId,
    origin,
    port: options.port,
    rpcUrl,
    settleIntervalMs: options.settleIntervalMs,
  });

  let settledHash: Hex | undefined;
  let served = 0;
  let refusal = "";
  try {
    await waitFor("the seller to answer its health check", 120_000, async () => {
      try {
        const response = await fetch(`${origin}${options.api ? "/nf/healthz" : "/healthz"}`);
        return response.ok ? true : undefined;
      } catch {
        return undefined;
      }
    });
    console.log(`  listening on ${origin}`);

    // -- 7. paid calls until the allowance runs out ------------------------

    const affordable = Number(setAside / options.price);
    const beforeCalls = await publicClient.getBlockNumber();

    if (options.agent) {
      // The agent demo is the caller instead of this process, which is the point of this run: the
      // same loop driven by the thing a buyer would actually point at a seller. `--route direct`
      // because the mixnet tunnel does not come up in a container without a real network path; a `nym` run
      // here would stall in setup and prove nothing.
      console.log("\n7. paid calls through apps/agent-demo, --route direct");
      const run = await runAgentDemo({
        session: `${sessionId}:${sessionKey}`,
        origin,
        vault: addresses.vault,
        calls: options.calls,
        timeoutMs: options.agentTimeoutMs,
      });
      if (run.code !== 0) throw new Error(`The agent exited ${run.code}.`);
      // Read off the agent's own output. Taking these from the plan instead would have made the
      // on-chain check below compare one assumption with another: a gate that served one call too
      // many, or refused with the wrong code, would have gone unnoticed in this mode.
      if (run.served === undefined) {
        throw new Error("The agent exited 0 but printed no count of the calls it was served.");
      }
      served = run.served;
      refusal = run.refusal;
    } else if (options.api) {
      console.log("\n7. plain requests through apps/helper, which finds the seller on chain");
      const run = await callThroughHelper(`${sessionId}:${sessionKey}`, options.port + 1, affordable);
      served = run.units;
      refusal = run.refusal;
    } else {
      console.log("\n7. signed calls through @nullfetch/client");
      const client = createNullFetchClient({
        session: `${sessionId}:${sessionKey}`,
        origin,
        chainId: CHAIN_ID,
        vault: addresses.vault,
        // A direct call to a local seller answers in milliseconds; 30s is a hang, not slowness.
        timeoutMs: 30_000,
      });

      for (let call = 1; call <= options.calls; call += 1) {
        const response = await client.fetch(`${origin}/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: call, method: "eth_blockNumber", params: [] }),
        });
        if (response.ok) {
          served += 1;
          const body = (await response.json()) as { result?: string };
          console.log(`  call ${call}: 200, upstream block ${body.result ?? "?"}`);
          continue;
        }
        const body = (await response.json()) as { error?: string };
        refusal = body.error ?? "";
        console.log(`  call ${call}: ${response.status} ${refusal}`);
        break;
      }
    }

    const counted = options.api ? "calls' worth" : "calls";
    console.log(`  served ${served} ${counted}, the set-aside covers ${affordable}`);
    if (served !== affordable) {
      throw new Error(`The gate served ${served} calls for ${affordable} calls' allowance.`);
    }
    if (refusal !== "allowance_exhausted") {
      throw new Error(`The call past the allowance was refused with "${refusal}", not allowance_exhausted.`);
    }

    // -- 8. the seller's own loop settles the batch ------------------------

    console.log("\n8. wait for the seller to settle");
    settledHash = await waitFor("a Settled event naming this session", options.settleTimeoutMs, async () => {
      const logs = await publicClient.getLogs({
        address: addresses.vault,
        event: settledEvent(),
        args: { apiId },
        fromBlock: beforeCalls,
        toBlock: "latest",
      });
      for (const log of logs) {
        const ids = log.args.sessionIds ?? [];
        if (ids.some((id) => id === sessionId)) return log.transactionHash;
      }
      return undefined;
    });
    const settledReceipt = await publicClient.getTransactionReceipt({ hash: settledHash });
    ledger.record("settle", "seller", settledHash, settledReceipt.blockNumber, settledReceipt.gasUsed);

    const settledSession = await publicClient.readContract({
      address: addresses.vault,
      abi: VAULT_ABI,
      functionName: "getSession",
      args: [sessionId],
    });
    const spent = await decryptOne(buyerSdk, (settledSession as { spent: Hex }).spent, addresses.vault);
    const charged = BigInt(served) * options.price;
    console.log(`  spent decrypts to ${spent}, expected ${charged}`);
    if (spent !== charged) throw new Error(`I2: the chain recorded ${spent} spent, not ${charged}.`);
  } finally {
    await stopSeller(child);
    api?.server.close();
  }

  // -- 9. the buyer withdraws ----------------------------------------------

  console.log("\n9. withdraw as the buyer");
  const freeBefore = await vaultBalance(publicClient, buyerSdk, addresses.vault, buyer.address);
  const buyerTokenBefore = await tokenBalance(publicClient, buyerSdk, addresses.token, buyer.address);
  console.log(`  free balance ${freeBefore} (the deposit less the set-aside, which is still committed)`);
  await send("withdraw", "buyer", {
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "withdraw",
    account: buyer,
    chain: bscTestnet,
  });

  // I7 is about the call going through, and the receipt already says it did. This is the other
  // half: an ERC-7984 transfer the vault cannot pay moves an encrypted zero instead of reverting,
  // so a successful receipt is not by itself proof that the buyer got their money. Both sides are
  // checked, because a vault that zeroed its own ledger and transferred nothing would pass either
  // one alone.
  const buyerTokenAfter = await tokenBalance(publicClient, buyerSdk, addresses.token, buyer.address);
  const vaultAfter = await vaultBalance(publicClient, buyerSdk, addresses.vault, buyer.address);
  const paidOut = buyerTokenAfter - buyerTokenBefore;
  console.log(`  the buyer's cUSDC balance is up ${paidOut}, the vault now holds ${vaultAfter} for them`);
  if (paidOut !== freeBefore) {
    throw new Error(`I7: withdraw() moved ${paidOut} to the buyer, not the ${freeBefore} the vault held.`);
  }
  if (vaultAfter !== 0n) {
    throw new Error(`I7: the vault still holds ${vaultAfter} free for the buyer after withdraw().`);
  }

  // -- 10. the seller withdraws revenue ------------------------------------

  console.log("\n10. withdraw revenue as the seller");
  const sellerSdk = sdkFor(publicClient, sellerWallet);
  const revenue = await vaultRevenue(publicClient, sellerSdk, addresses.vault, seller.address);
  const sellerTokenBefore = await tokenBalance(publicClient, sellerSdk, addresses.token, seller.address);
  console.log(`  revenue decrypts to ${revenue}`);
  await send("withdrawRevenue", "seller", {
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "withdrawRevenue",
    account: seller,
    chain: bscTestnet,
  });

  const sellerTokenAfter = await tokenBalance(publicClient, sellerSdk, addresses.token, seller.address);
  const revenueAfter = await vaultRevenue(publicClient, sellerSdk, addresses.vault, seller.address);
  const received = sellerTokenAfter - sellerTokenBefore;
  console.log(`  the seller's cUSDC balance is up ${received}, the vault now owes them ${revenueAfter}`);
  if (received !== revenue) {
    throw new Error(`I7: withdrawRevenue() moved ${received} to the seller, not the ${revenue} it owed.`);
  }
  if (revenueAfter !== 0n) {
    throw new Error(`I7: the vault still owes the seller ${revenueAfter} after withdrawRevenue().`);
  }

  // -- the report -----------------------------------------------------------

  const grace = await publicClient.readContract({
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "GRACE",
  });
  const closeableAt = expiresAt + BigInt(grace);
  write(options.report, {
    chainId: CHAIN_ID,
    vault: addresses.vault,
    token: addresses.token,
    underlying: addresses.underlying,
    buyer: buyer.address,
    seller: seller.address,
    apiId: apiId.toString(10),
    sessionId: sessionId.toString(10),
    sessionKeyAddress: sessionAccount.address,
    pricePerCall: options.price.toString(10),
    deposit: options.deposit.toString(10),
    setAside: setAside.toString(10),
    callsServed: served,
    refusedWith: refusal,
    revenue: revenue.toString(10),
    expiresAt: expiresAt.toString(10),
    closeableAfter: closeableAt.toString(10),
    closeableAfterIso: new Date(Number(closeableAt) * 1000).toISOString(),
    transactions: ledger.all(),
  });

  console.log(`\nthe loop ran end to end on chain ${CHAIN_ID}.`);
  console.log(`report: ${options.report}`);
  console.log(`session ${sessionId} can be closed after ${new Date(Number(closeableAt) * 1000).toISOString()}:`);
  console.log(`  npm run smoke:testnet -- --finish ${sessionId}`);
}

// ------------------------------------------------------------ the last leg

/** Sends one transaction, waits for its receipt, refuses a revert and records the hash. */
type Send = (
  step: string,
  by: "buyer" | "seller",
  request: Parameters<WalletClient["writeContract"]>[0],
) => Promise<TransactionReceipt>;

interface FinishContext {
  publicClient: PublicClient;
  addresses: Deployment;
  send: Send;
  ledger: Ledger;
  report: string;
}

/**
 * Revokes, closes and withdraws what a session had left.
 *
 * Separate from the main run because `closeSession` cannot happen in the same few minutes: the
 * contract requires `block.timestamp > end + GRACE`, and the shortest session the contract will
 * open plus GRACE is four hours.
 */
async function finish(sessionId: bigint, context: FinishContext): Promise<void> {
  const { publicClient, addresses, send, ledger } = context;
  const buyer = privateKeyToAccount(privateKey("DEPLOYER_PRIVATE_KEY"));

  const session = (await publicClient.readContract({
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "getSession",
    args: [sessionId],
  })) as { buyer: Address; closed: boolean; revokedAt: bigint };
  if (session.buyer.toLowerCase() !== buyer.address.toLowerCase()) {
    throw new Error(`Session ${sessionId} belongs to ${session.buyer}, not to this buyer.`);
  }
  if (session.closed) throw new Error(`Session ${sessionId} is already closed.`);

  console.log(`finishing session ${sessionId}`);
  if (session.revokedAt === 0n) {
    await send("revokeSession", "buyer", {
      address: addresses.vault,
      abi: VAULT_ABI,
      functionName: "revokeSession",
      args: [sessionId],
      account: buyer,
      chain: bscTestnet,
    });
  } else {
    console.log("  already revoked");
  }

  const end = await publicClient.readContract({
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "sessionEnd",
    args: [sessionId],
  });
  const grace = await publicClient.readContract({
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "GRACE",
  });
  const closeableAt = BigInt(end) + BigInt(grace);
  const now = (await publicClient.getBlock()).timestamp;
  if (now <= closeableAt) {
    const iso = new Date(Number(closeableAt) * 1000).toISOString();
    console.log(`  the settlement window is still open. Close after ${iso} (${closeableAt - now}s from now).`);
    write(context.report, { sessionId: sessionId.toString(10), closeableAfterIso: iso, transactions: ledger.all() });
    return;
  }

  await send("closeSession", "buyer", {
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "closeSession",
    args: [sessionId],
    account: buyer,
    chain: bscTestnet,
  });
  await send("withdraw", "buyer", {
    address: addresses.vault,
    abi: VAULT_ABI,
    functionName: "withdraw",
    account: buyer,
    chain: bscTestnet,
  });

  write(context.report, { sessionId: sessionId.toString(10), closed: true, transactions: ledger.all() });
  console.log(`\nsession ${sessionId} closed and the rest withdrawn.`);
}

// ----------------------------------------------------------------- helpers

/** The `Settled` event, read off the generated ABI so it cannot drift from the contract. */
function settledEvent(): Extract<(typeof VAULT_ABI)[number], { type: "event"; name: "Settled" }> {
  const event = VAULT_ABI.find((entry) => entry.type === "event" && entry.name === "Settled");
  if (event === undefined) throw new Error("The vault ABI carries no Settled event. Run npm run abi:gate.");
  return event as Extract<(typeof VAULT_ABI)[number], { type: "event"; name: "Settled" }>;
}

// Both ids are read off the receipt's own event rather than from a counter, because a counter read
// after the fact can have moved on if anything else registered or opened in between.

function apiIdFrom(logs: Log[]): bigint {
  const first = parseEventLogs({ abi: VAULT_ABI, logs, eventName: "ApiRegistered" })[0];
  if (first === undefined) throw new Error("The receipt carries no ApiRegistered event.");
  return first.args.apiId;
}

function sessionIdFrom(logs: Log[]): bigint {
  const first = parseEventLogs({ abi: VAULT_ABI, logs, eventName: "SessionOpened" })[0];
  if (first === undefined) throw new Error("The receipt carries no SessionOpened event.");
  return first.args.sessionId;
}

async function decryptOne(sdk: ZamaSDK, handle: Hex, vault: Address): Promise<bigint> {
  await sdk.permits.grantPermit([vault]);
  const values = await sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: vault }], {
    timeout: 60_000,
  });
  const value = values[handle];
  if (typeof value !== "bigint") throw new Error(`The relayer returned no value for ${handle}.`);
  return value;
}

/** An encrypted slot that was never written. The relayer has nothing to say about one. */
const ZERO_HANDLE = `0x${"0".repeat(64)}` as Hex;

/**
 * Decrypts a handle, reading the uninitialised handle as zero.
 *
 * A balance that has never been credited is `bytes32(0)`, not a ciphertext of zero, and asking the
 * relayer about it fails. Every before-and-after reading here has to cope with that, because the
 * buyer's first run starts from exactly that state.
 */
async function decryptOrZero(sdk: ZamaSDK, handle: Hex, contract: Address): Promise<bigint> {
  if (handle === ZERO_HANDLE) return 0n;
  return decryptOne(sdk, handle, contract);
}

/** The buyer's or seller's confidential cUSDC balance, in the clear, for this process only. */
async function tokenBalance(
  publicClient: PublicClient,
  sdk: ZamaSDK,
  token: Address,
  account: Address,
): Promise<bigint> {
  const handle = (await publicClient.readContract({
    address: token,
    abi: CUSDC_ABI,
    functionName: "confidentialBalanceOf",
    args: [account],
  })) as Hex;
  return decryptOrZero(sdk, handle, token);
}

/** What the vault holds for an account that is not committed to a session. */
async function vaultBalance(
  publicClient: PublicClient,
  sdk: ZamaSDK,
  vault: Address,
  account: Address,
): Promise<bigint> {
  const handle = (await publicClient.readContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "confidentialBalanceOf",
    args: [account],
  })) as Hex;
  return decryptOrZero(sdk, handle, vault);
}

/** The revenue the vault owes a seller. */
async function vaultRevenue(
  publicClient: PublicClient,
  sdk: ZamaSDK,
  vault: Address,
  account: Address,
): Promise<bigint> {
  const handle = (await publicClient.readContract({
    address: vault,
    abi: VAULT_ABI,
    functionName: "confidentialRevenueOf",
    args: [account],
  })) as Hex;
  return decryptOrZero(sdk, handle, vault);
}

/** The shape `spawn` returns for `stdio: ["ignore", "pipe", "pipe"]`: no stdin, both others piped. */
type SellerProcess = ChildProcessByStdio<null, Readable, Readable>;

interface SellerOptions {
  apiId: bigint;
  origin: string;
  port: number;
  rpcUrl: string;
  settleIntervalMs: number;
  /** Set to run the general gate in front of this API rather than the demo seller. */
  api?: SmokeApi;
}

interface SmokeApi {
  server: Server;
  url: string;
  /** What the API asks for, as an API that already has customers does. */
  key: string;
}

/**
 * An ordinary API: more than one route, no answer without its own key, a 404 for what it does not
 * have, and its own address written into its answers.
 */
async function startApi(): Promise<SmokeApi> {
  const key = randomBytes(16).toString("hex");
  const server = createServer((request, response) => {
    const known = request.url !== "/v1/missing";
    response.statusCode = request.headers["x-api-key"] !== key ? 401 : known ? 200 : 404;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ path: request.url, next: `http://${request.headers.host}/v1/items/next` }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key };
}

/**
 * Starts the seller as a child process: the demo one, or the general gate when there is an API.
 *
 * Its configuration goes in through the environment, never argv. It inherits the settler key and
 * the transport secret from this process's environment, which is where they already are. The
 * buyer's key is taken back out: a seller has no business holding it, and a smoke run is the wrong
 * place to get casual about which process holds which key.
 */
function startSeller(options: SellerOptions): SellerProcess {
  const inherited = { ...process.env };
  delete inherited.DEPLOYER_PRIVATE_KEY;

  const upstream: Record<string, string> =
    options.api === undefined
      ? // The seller proxies to the same chain 97 endpoint unless it was given its own.
        { DEMO_UPSTREAM_RPC_URL: process.env.DEMO_UPSTREAM_RPC_URL ?? options.rpcUrl }
      : {
          NF_UPSTREAM_URL: options.api.url,
          NF_ROUTES: "GET /v1/*, GET /v1/report x2",
          NF_UPSTREAM_HEADERS: JSON.stringify({ "x-api-key": options.api.key }),
        };

  const child = spawn(process.execPath, [options.api === undefined ? SELLER_ENTRY : GATE_ENTRY], {
    cwd: ROOT,
    env: {
      ...inherited,
      NF_API_ID: options.apiId.toString(10),
      NF_PUBLIC_ORIGIN: options.origin,
      NF_PORT: String(options.port),
      NF_CHAIN_ID: String(CHAIN_ID),
      // Shorter than the 120s default so a smoke run does not sit idle waiting for a batch.
      NF_SETTLE_INTERVAL_MS: String(options.settleIntervalMs),
      ...upstream,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk: Buffer) => process.stdout.write(redact(`  [seller] ${chunk.toString()}`)));
  child.stderr.on("data", (chunk: Buffer) => process.stderr.write(redact(`  [seller] ${chunk.toString()}`)));
  // A child that fails to spawn emits this and no exit, and an unhandled 'error' on a child would
  // take the whole run down with a stack trace instead of the health-check timeout's own message.
  child.on("error", (error: Error) => process.stderr.write(`  [seller] failed to start: ${error.message}\n`));
  return child;
}

/**
 * Spends a session the way a tool that has never heard of NullFetch would: with `fetch`, against the
 * helper's address, no key and no signature.
 *
 * Nothing tells the helper who the seller is. It reads that from the vault, so this also checks that
 * the listing on chain is enough to find the gate.
 */
async function callThroughHelper(
  session: string,
  port: number,
  affordable: number,
): Promise<{ units: number; refusal: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, NULLFETCH_SESSION: session };
  for (const name of ["DEPLOYER_PRIVATE_KEY", "SETTLER_PRIVATE_KEY", "TRANSPORT_KEY_DERIVATION_SECRET"]) {
    delete env[name];
  }
  const child = spawn(process.execPath, [HELPER_ENTRY, "--port", String(port)], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk: Buffer) => process.stdout.write(redact(`  [helper] ${chunk.toString()}`)));
  child.stderr.on("data", (chunk: Buffer) => process.stderr.write(redact(`  [helper] ${chunk.toString()}`)));
  child.on("error", (error: Error) => process.stderr.write(`  [helper] failed to start: ${error.message}\n`));

  const helper = `http://127.0.0.1:${port}`;
  let units = 0;
  try {
    await waitFor("the helper to answer", 60_000, async () => {
      try {
        return (await fetch(`${helper}/nf/info`)).ok ? true : undefined;
      } catch {
        return undefined;
      }
    });

    // The dear route and the missing one first, so the total is only right if both were priced as
    // the seller said. Then the ordinary route until the gate refuses.
    const paths = ["/v1/report", "/v1/missing"];
    for (let item = 1; item <= affordable + 1; item += 1) paths.push(`/v1/items/${item}?full=1`);
    for (const path of paths) {
      const response = await fetch(`${helper}${path}`);
      const charged = response.headers.get(CHARGED_HEADER);
      const body = (await response.json()) as { path?: string; next?: string; error?: string };
      if (charged === null) return { units, refusal: body.error ?? "" };

      const expected = path === "/v1/report" ? 2 : path === "/v1/missing" ? 0 : 1;
      if (Number(charged) !== expected) throw new Error(`${path} was charged x${charged}, not x${expected}.`);
      if (body.path !== path) throw new Error(`Asked for ${path} and the API was asked for ${body.path}.`);
      if (body.next !== `${helper}/v1/items/next`) throw new Error(`A link in the answer leads to ${body.next}.`);
      units += expected;
    }
    return { units, refusal: "" };
  } finally {
    await stopSeller(child);
  }
}

interface AgentOptions {
  session: string;
  origin: string;
  vault: Address;
  calls: number;
  timeoutMs: number;
}

/** What the agent itself reported, read off its own output rather than assumed from the plan. */
interface AgentRun {
  code: number;
  /** Undefined when the agent printed no count, which is a failure in itself. */
  served: number | undefined;
  refusal: string;
}

/**
 * Runs apps/agent-demo against the live seller and returns its exit code.
 *
 * The session string goes in through the environment, because the agent refuses `--session` and
 * is right to: a command line is world-readable in /proc. `--route direct` is deliberate here,
 * not a convenience: the mixnet tunnel does not come up in a container without a real network path, and a run that
 * silently fell back to a direct call while claiming to be routed would be worse than one that
 * says plainly which route it took. A direct run writes no Routing Report, so there is no file
 * pretending a routing claim was checked.
 */
async function runAgentDemo(options: AgentOptions): Promise<AgentRun> {
  // The agent holds no keys. It signs with the session key it is handed and talks to one local
  // port, so the two wallet keys and the transport secret in this process's environment have no
  // use to it and are taken back out, the same way the seller is denied the buyer's key.
  const env: NodeJS.ProcessEnv = { ...process.env, NULLFETCH_SESSION: options.session };
  delete env.DEPLOYER_PRIVATE_KEY;
  delete env.SETTLER_PRIVATE_KEY;
  delete env.TRANSPORT_KEY_DERIVATION_SECRET;

  const child = spawn(
    process.execPath,
    [
      join(ROOT, "apps", "agent-demo", "src", "cli.ts"),
      "--route",
      "direct",
      "--gate",
      options.origin,
      "--path",
      "/rpc",
      "--calls",
      String(options.calls),
      "--chain-id",
      String(CHAIN_ID),
      "--vault",
      options.vault,
    ],
    { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
  );

  // Kept so the counts in the report are the agent's own and not this script's arithmetic.
  let transcript = "";
  const keep = (chunk: Buffer): void => {
    transcript = `${transcript}${chunk.toString()}`.slice(-16_384);
  };
  child.stdout.on("data", (chunk: Buffer) => {
    keep(chunk);
    process.stdout.write(redact(`  [agent] ${chunk.toString()}`));
  });
  child.stderr.on("data", (chunk: Buffer) => {
    keep(chunk);
    process.stderr.write(redact(`  [agent] ${chunk.toString()}`));
  });

  const code = await new Promise<number>((resolve) => {
    // A child that never exits would otherwise hold the run open for as long as the shell lives.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(1);
    }, options.timeoutMs);
    // `spawn` reports a failure to start here, not as a non-zero exit; without this the promise
    // would never settle and the script would wait on its own timeout instead of saying why.
    child.once("error", () => {
      clearTimeout(timer);
      resolve(1);
    });
    child.once("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode ?? 1);
    });
  });

  const counted = /(\d+) call\(s\) served of (\d+) attempted/.exec(transcript);
  const refused = /the gate refused with ([a-z_]+)/.exec(transcript);
  return {
    code,
    served: counted === undefined || counted === null ? undefined : Number(counted[1]),
    refusal: refused === undefined || refused === null ? "" : (refused[1] ?? ""),
  };
}

async function stopSeller(child: SellerProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  console.log("  the demo seller stopped");
}

/**
 * Writes the run's record.
 *
 * The report holds decrypted amounts in the clear: the set-aside, what was spent, the revenue. That
 * is the point of it, and `.gitignore` covers `smoke-report*.json` for exactly that reason. A
 * `--report` somewhere else is not covered, so it says so rather than quietly leaving a file with
 * a buyer's numbers where `git add .` would pick it up.
 */
function write(path: string, body: Record<string, unknown>): void {
  if (!/^smoke-report.*\.json$/.test(basename(path))) {
    console.log(`  note: ${path} is outside the smoke-report*.json pattern .gitignore covers, and holds amounts`);
  }
  writeFileSync(path, `${JSON.stringify({ ranAt: new Date().toISOString(), ...body }, null, 2)}\n`);
}

await main().then(
  () => {
    // Explicit, because the run is over and the process would otherwise sit there. The Zama SDK's
    // WASM runtime spawns workers that hold the event loop open, so nothing unrefs itself when the
    // last transaction lands. Found by running it: every step passed and the process never exited.
    process.exit(0);
  },
  (error: unknown) => {
    process.stderr.write(redact(`\nsmoke: ${error instanceof Error ? error.message : "the run failed"}\n`));
    process.exit(1);
  },
);
