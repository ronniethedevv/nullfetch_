// Deploys NullFetchVault to BNB Smart Chain testnet and records the result in deployments.json.
//
// Three steps, in this order:
//   1. Pre-flight. The environment variables are present, and deployments.json has no vault
//      recorded for this chain. A recorded vault is only replaced with --force, because the
//      gate, the client and the web app all read this file, and a token address is immutable
//      in a deployed vault.
//   2. forge script, broadcasting.
//   3. Record the address and the receipt's block number from the broadcast artifact. The
//      receipt is the honest source for the block: the number the script itself sees is the
//      block it simulated against, not the one the transaction landed in.
//
// No secret reaches a command line. The Solidity script reads DEPLOYER_PRIVATE_KEY from the
// environment itself, and the RPC URL is passed as the foundry.toml alias, not as a URL, because
// a provider URL usually carries an API key in its path. Nothing here prints either one.
//
// Forge does write the signing key to contracts/cache/<script>/<chain>/run-latest.json, which it
// calls out as "Sensitive values saved to" at the end of a run. That path is gitignored, and this
// script deletes it when the run finishes, so the key does not sit on disk afterwards.
//
// Usage: npm run deploy:testnet            deploy and record
//        npm run deploy:testnet -- --dry-run   simulate only, record nothing
//        npm run deploy:testnet -- --force     replace a recorded deployment
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress } from "viem";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHAIN_ID = 97;
const RPC_ALIAS = "bnb_smart_chain_testnet";
const DEPLOYMENTS = join(ROOT, "deployments.json");
const BROADCAST = join(ROOT, "contracts", "broadcast", "DeployVault.s.sol", String(CHAIN_ID), "run-latest.json");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");

function fail(message) {
  console.error(`deploy: ${message}`);
  process.exit(1);
}

// -- 1. pre-flight ----------------------------------------------------------

for (const name of ["BNB_SMART_CHAIN_TESTNET_RPC_URL", "DEPLOYER_PRIVATE_KEY"]) {
  if (!process.env[name]) fail(`${name} is not set. See .env.example.`);
}

const deployments = JSON.parse(readFileSync(DEPLOYMENTS, "utf8"));
const entry = deployments[String(CHAIN_ID)];
if (!entry) fail(`deployments.json has no entry for chain ${CHAIN_ID}.`);
if (!entry.token) fail(`deployments.json records no token for chain ${CHAIN_ID}.`);
if (entry.vault && !force) {
  fail(`chain ${CHAIN_ID} already has a vault at ${entry.vault}. Pass --force to replace it.`);
}

// -- 2. deploy --------------------------------------------------------------

// Run from inside contracts/ rather than with --root: --root leaves the script path resolved
// against the caller's directory, so forge cannot find it from the repository root.
const forgeArgs = ["forge", "script", "script/DeployVault.s.sol:DeployVault", "--rpc-url", RPC_ALIAS];
if (!dryRun) forgeArgs.push("--broadcast");

const run = spawnSync(process.execPath, [join(ROOT, "scripts", "forge.mjs"), ...forgeArgs], {
  cwd: join(ROOT, "contracts"),
  stdio: "inherit",
  env: { ...process.env, FOUNDRY_PROFILE: "deploy" },
});

// Whatever happened, take forge's copy of the signing key off the disk.
rmSync(join(ROOT, "contracts", "cache", "DeployVault.s.sol"), { recursive: true, force: true });

if (run.status !== 0) fail(`forge script exited ${run.status}.`);

if (dryRun) {
  console.log("deploy: simulated only, nothing broadcast and nothing recorded.");
  process.exit(0);
}

// -- 3. record --------------------------------------------------------------

let broadcast;
try {
  broadcast = JSON.parse(readFileSync(BROADCAST, "utf8"));
} catch (error) {
  fail(`could not read the broadcast artifact at ${BROADCAST}: ${error.message}`);
}

const created = (broadcast.transactions ?? []).find(
  (tx) => tx.transactionType === "CREATE" && tx.contractName === "NullFetchVault",
);
if (!created?.contractAddress) fail("the broadcast artifact holds no NullFetchVault creation.");

const receipt = (broadcast.receipts ?? []).find((r) => r.transactionHash === created.hash);
if (!receipt?.blockNumber) fail(`no receipt for ${created.hash} in the broadcast artifact.`);
// No status in the artifact means this run did not establish that the deployment succeeded, so it
// is treated as a failure. Defaulting to 0x1 put the one assumption that must never be made, that
// an unconfirmed transaction worked, behind a `??`.
if (receipt.status === undefined) fail(`the receipt for ${created.hash} carries no status, so success is unproven.`);
if (BigInt(receipt.status) !== 1n) fail(`the deployment transaction reverted: ${created.hash}`);

// Checksummed, because the rest of the repository writes the address that way and a lowercase one
// here means every doc and fixture gets corrected by hand after a deploy.
entry.vault = getAddress(created.contractAddress);
entry.deploymentBlock = Number(BigInt(receipt.blockNumber));
// A listing belongs to the vault it was registered in.
delete entry.demoSeller;
writeFileSync(DEPLOYMENTS, `${JSON.stringify(deployments, null, 2)}\n`);

console.log(`deploy: vault ${entry.vault} at block ${entry.deploymentBlock}`);
console.log(`deploy: ${entry.explorer}/address/${entry.vault}`);
console.log("deploy: recorded in deployments.json. Verify with: npm run verify:testnet");
