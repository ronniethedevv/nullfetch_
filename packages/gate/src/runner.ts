import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { createChainSettler } from "./chain-settler.ts";
import { createChainSessionSource } from "./chain.ts";
import type { GateConfig } from "./config.ts";
import { createZamaDecryptor } from "./decrypt.ts";
import { loadDeployment } from "./deployment.ts";
import { createEncryptionThread } from "./encryption-thread.ts";
import { GateStartupError, oneLine } from "./errors.ts";
import { MAX_CHAIN_AGE_SECONDS, createGate } from "./gate.ts";
import { listingOriginError, listingOriginProblem } from "./listing-origin.ts";
import { startPolling } from "./poll.ts";
import { createReceiptBook } from "./receipts.ts";
import { checkInfoPage, closeServer, createSellerHandler } from "./server.ts";
import type { RequestHandler, SellerIdentity } from "./server.ts";
import { createSettlementLoop } from "./settlement.ts";
import { VAULT_ABI } from "./vault-abi.ts";
import { createX402Processor } from "./x402-chain.ts";
import { createX402Door } from "./x402.ts";
import type { X402Door } from "./x402.ts";

/** How long open answers get to finish at shutdown. Hosts kill a process five to ten seconds in. */
const SHUTDOWN_GRACE_MS = 3_000;

/** How long to wait for an x402 payment to land. The caller is waiting for their answer meanwhile. */
const PAYMENT_TIMEOUT_MS = 30_000;

export interface RunningGate {
  /** The port the server is listening on, which is the configured one unless it was 0. */
  port: number;
  stop(): Promise<void>;
}

/**
 * Starts a gate from its configuration: sessions from the chain, settlement, and the HTTP server.
 *
 * `handler` replaces what answers requests, for a seller with rules of its own to apply before a
 * call is paid for. The demo seller uses it to refuse JSON-RPC methods it does not serve.
 *
 * The order matters. Everything that can fail on bad configuration fails before the socket opens,
 * so a running process is one that is actually metering. Sessions are loaded before the first
 * request is served, because a gate with an empty cache refuses every request as an unknown
 * session, which reads to a buyer as the seller having lost their money.
 */
export async function startGate(
  config: GateConfig,
  handler: (seller: SellerIdentity) => RequestHandler = (seller) => createSellerHandler(seller, config),
): Promise<RunningGate> {
  const deployment = await loadDeployment(config.deploymentPath, config.chainId);

  const chain = config.chainId === bscTestnet.id ? bscTestnet : unknownChain(config.chainId, config.rpcUrl);
  const transport = http(config.rpcUrl);
  const publicClient = createPublicClient({ chain, transport });
  // Settlements and x402 payments can be sent at the same moment, and both numbered the same without this.
  const account = privateKeyToAccount(config.settlerKey, config.x402 === undefined ? {} : { nonceManager });
  const walletClient = createWalletClient({ account, chain, transport });

  const decryptor = createZamaDecryptor({
    publicClient,
    walletClient,
    vault: deployment.vault,
    transportKeyPairDerivationSecret: config.transportSecret,
  });

  const sessions = await createChainSessionSource({
    client: publicClient,
    vault: deployment.vault,
    apiId: config.apiId,
    decryptor,
    onUnread: (sessionId, error) => report(`reading the amounts of session ${sessionId}`, error),
  });

  // The listing is the chain's to define as well, and disagreeing with it about the origin costs
  // every request rather than some usage. Checked here, before anything binds a port, because the
  // failure is otherwise invisible: the seller starts, /healthz passes, and each paid call comes
  // back 401 with a log line saying only that the signature did not verify.
  const readApi = () =>
    publicClient.readContract({
      address: deployment.vault,
      abi: VAULT_ABI,
      functionName: "getApi",
      args: [config.apiId],
    });
  const api = await readApi();
  const problem = listingOriginProblem(api.endpoint, config.publicOrigin);
  if (problem !== undefined) throw new GateStartupError(listingOriginError(config.apiId, problem));

  // `GRACE` comes off the contract rather than from configuration: the settlement window is the
  // chain's to define, and a seller that disagreed about it would either settle too late or give
  // up on usage the chain would still have taken.
  const graceSeconds = BigInt(
    await publicClient.readContract({ address: deployment.vault, abi: VAULT_ABI, functionName: "GRACE" }),
  );

  const receipts = createReceiptBook({ chainId: config.chainId, vault: deployment.vault, account });

  await mkdir(dirname(config.statePath), { recursive: true });
  const gate = await createGate({
    chainId: config.chainId,
    vault: deployment.vault,
    apiId: config.apiId,
    publicOrigin: config.publicOrigin,
    upstreamUrl: config.upstreamUrl,
    ...(config.forward === undefined ? {} : { forward: config.forward }),
    ...(config.routes === undefined ? {} : { routes: config.routes }),
    ...(config.upstreamHeaders === undefined ? {} : { upstreamHeaders: config.upstreamHeaders }),
    ...(config.chargeErrors === undefined ? {} : { chargeErrors: config.chargeErrors }),
    ...(config.identifyBuyer === undefined ? {} : { identifyBuyer: config.identifyBuyer }),
    ...(config.rewriteLinks === undefined ? {} : { rewriteLinks: config.rewriteLinks }),
    sessions,
    receipts,
    statePath: config.statePath,
    fetch: watchForRefusals(globalThis.fetch.bind(globalThis)),
  });

  await gate.refresh();
  const price = remember(api.pricePerCall, async () => (await readApi()).pricePerCall);

  let x402: X402Door | undefined;
  if (config.x402 !== undefined) {
    const { underlying } = deployment;
    if (underlying === undefined) {
      throw new GateStartupError(
        `NF_X402 is on, and ${config.deploymentPath} does not name the token to be paid in. It goes under "underlying".`,
      );
    }
    const { minimum, payTo = account.address } = config.x402;
    x402 = createX402Door({
      gate,
      chainId: config.chainId,
      token: underlying,
      payTo,
      price,
      minimum,
      ...(config.about?.description === undefined ? {} : { description: config.about.description }),
      processor: createX402Processor(walletClient, PAYMENT_TIMEOUT_MS),
      onUnconfirmed: (transaction) => {
        process.stderr.write(`x402 payment ${transaction} was sent and has not been seen to land.\n`);
        // If it never lands, every later transaction would wait behind its number.
        nonceManager.reset({ address: account.address, chainId: config.chainId });
      },
    });
    process.stdout.write(`Also taking x402 payments, to ${payTo}. They are public.\n`);
  }

  const seller: SellerIdentity = {
    gate,
    address:
      config.trustedHeader === undefined
        ? { trustedHops: config.trustedHops }
        : { trustedHops: config.trustedHops, trustedHeader: config.trustedHeader },
    apiId: config.apiId,
    chainId: config.chainId,
    vault: deployment.vault,
    price,
    receipts,
    ...(x402 === undefined ? {} : { x402 }),
    ...(config.about === undefined ? {} : { about: config.about }),
    ...(config.docsUrl === undefined ? {} : { docsUrl: config.docsUrl }),
    ...(config.maxBodyBytes === undefined ? {} : { maxBodyBytes: config.maxBodyBytes }),
    ...(deployment.app === undefined ? {} : { appUrl: deployment.app }),
  };
  checkInfoPage(seller, api.pricePerCall);

  const settlement = createSettlementLoop({
    gate,
    sender: createChainSettler({
      publicClient,
      walletClient,
      vault: deployment.vault,
      transportKeyPairDerivationSecret: config.transportSecret,
      encrypt: createEncryptionThread({ rpcUrl: config.rpcUrl }),
    }),
    apiId: config.apiId,
    graceSeconds,
    threshold: config.settleThreshold,
    intervalMs: config.settleIntervalMs,
    onError: (error) => {
      report("settlement", error);
      nonceManager.reset({ address: account.address, chainId: config.chainId });
    },
    onSettled: (batch, hash) => {
      // Ids and a transaction hash, both already public on chain. No amounts: they are the
      // buyer's, and this line would otherwise publish what the encryption is for.
      process.stdout.write(`settled ${batch.sessionIds.length} session(s) in ${hash}\n`);
    },
  });

  // One loop, which refreshes and writes the state file together: one written from a second timer could
  // record usage against a session the cache had not loaded yet.
  const stopPolling = startPolling(gate, {
    persist: true,
    onError: (error, doing) => report(doing, error),
    onTakingCalls: (taking) =>
      void process.stderr.write(
        taking
          ? "The chain can be read again. Taking calls.\n"
          : `No block from the last ${MAX_CHAIN_AGE_SECONDS} seconds could be read, so no calls are taken until one can. Check BNB_SMART_CHAIN_TESTNET_RPC_URL.\n`,
      ),
  });

  const server = createServer(handler(seller));

  settlement.start();
  const port = await listen(server, config);

  return {
    port,
    async stop() {
      settlement.stop();
      stopPolling();
      await closeServer(server, SHUTDOWN_GRACE_MS);
      // After the socket is closed, so that the nonce of every call that was served is in it.
      await gate.persist();
    },
  };
}

function listen(server: ReturnType<typeof createServer>, config: GateConfig): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : config.port);
    });
  });
}

/**
 * A value read again at most once a minute, whoever asks and however often.
 *
 * The page that shows it is free and unsigned, so without this anyone could spend the seller's RPC
 * allowance by reloading it. A read that fails leaves the last answer standing.
 */
export function remember<T>(first: T, read: () => Promise<T>, now: () => number = Date.now): () => Promise<T> {
  let value = first;
  let readAgainAt = now() + 60_000;
  return async () => {
    if (now() >= readAgainAt) {
      readAgainAt = now() + 60_000;
      value = await read().catch(() => value);
    }
    return value;
  };
}

/**
 * Says so when the API turns the gate away, or sends it somewhere it cannot go.
 *
 * Buyers are not charged for either and cannot fix one, so without these lines a wrong key is an API
 * that earns nothing and a seller who was never told. At most once a minute.
 */
export function watchForRefusals(
  fetchImpl: typeof globalThis.fetch,
  tell: (line: string) => void = (line) => void process.stderr.write(line),
): typeof globalThis.fetch {
  let quietUntil = 0;
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    const problem = problemWith(String(input), response);
    if (problem !== undefined && Date.now() >= quietUntil) {
      quietUntil = Date.now() + 60_000;
      tell(problem);
    }
    return response;
  };
}

function problemWith(asked: string, response: Response): string | undefined {
  if (response.status === 401) {
    return "The API answered 401, so it did not accept the gate. Check NF_UPSTREAM_HEADERS.\n";
  }
  const location = response.headers.get("location") ?? "";
  if (asked.startsWith("http:") && location.toLowerCase() === asked.replace("http:", "https:").toLowerCase()) {
    return "The API sends http requests to https, so no call gets through. Put https in NF_UPSTREAM_URL.\n";
  }
  return undefined;
}

function unknownChain(id: number, rpcUrl: string) {
  return defineChain({
    id,
    name: `chain ${id}`,
    nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

/** Errors from the background loops. */
function report(what: string, error: unknown): void {
  process.stderr.write(`${what} failed: ${oneLine(error)}\n`);
}
