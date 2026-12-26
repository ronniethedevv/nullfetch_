// Checks a seller's receipt against the chain:
//
//   npm run receipt -- receipt.json [answer-file]
//
// Reads the vault and nothing else. No key is needed, and nothing is sent to the seller.

import { readFile } from "node:fs/promises";
import { createPublicClient, http } from "viem";
import type { Address } from "viem";
import { bscTestnet } from "viem/chains";
import { readReceipt, receiptSigners, sha256 } from "../packages/client/src/index.ts";
import { VAULT_ABI } from "../packages/gate/src/vault-abi.ts";
import deployments from "../deployments.json" with { type: "json" };

const say = (line: string): void => void process.stdout.write(`${line}\n`);

async function main(): Promise<boolean> {
  const [file, answerFile] = process.argv.slice(2);
  if (file === undefined) throw new Error("Name the receipt's file, and after it the answer's if you have it.");
  const receipt = readReceipt(JSON.parse(await readFile(file, "utf8")));
  if (receipt === undefined) throw new Error("That file is not a receipt.");
  const { request, answer } = receipt;
  // The one vault this knows. A receipt can name any address, and one of its writer's own would say anything.
  const vault = deployments["97"].vault as Address;
  if (receipt.chainId !== bscTestnet.id || receipt.vault.toLowerCase() !== vault.toLowerCase()) {
    throw new Error("The receipt is for another vault than the one in deployments.json.");
  }

  const signers = await receiptSigners(receipt);
  if (signers === undefined) throw new Error("The receipt's signatures cannot be read.");
  const client = createPublicClient({
    transport: http(process.env.BNB_SMART_CHAIN_TESTNET_RPC_URL?.trim() || undefined),
    chain: bscTestnet,
  });
  const read = { address: vault, abi: VAULT_ABI } as const;
  const session = await client.readContract({ ...read, functionName: "getSession", args: [BigInt(request.sessionId)] });
  const api = await client.readContract({ ...read, functionName: "getApi", args: [session.apiId] });

  const checks: [string, boolean][] = [
    ["The request was signed by the app the buyer approved.", signers.app === session.sessionKey],
    ["The answer was signed by the key the seller settles with.", signers.seller === api.settler],
    [
      "The request was for this seller's address.",
      URL.canParse(api.endpoint) && new URL(api.endpoint).origin === request.origin,
    ],
  ];
  if (answerFile !== undefined) {
    const same = (await sha256(await readFile(answerFile))) === answer.bodySha256.toLowerCase();
    checks.push(["The file is the answer that was signed.", same]);
  }

  say(`Session ${request.sessionId}, API #${session.apiId}: ${JSON.stringify(api.name)}`);
  say(
    `${request.method} ${JSON.stringify(request.path)} answered ${answer.status} at ${new Date(answer.servedAt * 1000).toISOString()}`,
  );
  say(
    answer.units === 0
      ? "It was not charged."
      : `It was charged as ${answer.units} at ${session.pricePerCall} base units of cUSDC each.`,
  );
  say(`By the seller's count, the session had cost ${answer.sessionTotal} base units of cUSDC by then.`);
  say("");
  for (const [claim, holds] of checks) say(`${holds ? "yes" : "NO "}  ${claim}`);
  if (signers.seller !== api.settler) say("     A seller can change that key. If they have, this cannot tell.");
  return checks.every(([, holds]) => holds);
}

main().then(
  (good) => void (process.exitCode = good ? 0 : 1),
  (error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message.split("\n", 1)[0] : "The receipt could not be checked."}\n`,
    );
    process.exitCode = 1;
  },
);
