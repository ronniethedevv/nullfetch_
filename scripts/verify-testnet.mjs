// Verifies the deployed NullFetchVault's source on BNB Smart Chain testnet.
//
// Sourcify, not Etherscan: Etherscan v2 lists chain 97 as needing a paid plan, and Sourcify
// supports it free and is Foundry's own default verifier. Pass --verifier <name> to use another;
// Foundry reads ETHERSCAN_API_KEY from the environment itself, so no key goes on a command line.
//
// Usage: npm run verify:testnet [-- --verifier etherscan]
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHAIN_ID = 97;

const args = process.argv.slice(2);
const verifierIndex = args.indexOf("--verifier");
const verifier = verifierIndex === -1 ? "sourcify" : args[verifierIndex + 1];
if (!verifier) {
  console.error("verify: --verifier needs a name");
  process.exit(2);
}

const deployments = JSON.parse(readFileSync(join(ROOT, "deployments.json"), "utf8"));
const entry = deployments[String(CHAIN_ID)];
if (!entry?.vault) {
  console.error(`verify: deployments.json records no vault for chain ${CHAIN_ID}. Deploy first.`);
  process.exit(1);
}

// The constructor takes one address, so the encoding is the address left-padded to 32 bytes.
const constructorArgs = `0x${entry.token.replace(/^0x/, "").toLowerCase().padStart(64, "0")}`;

const forgeArgs = [
  "forge",
  "verify-contract",
  "--root",
  "contracts",
  "--chain",
  String(CHAIN_ID),
  "--verifier",
  verifier,
  "--constructor-args",
  constructorArgs,
  "--watch",
  entry.vault,
  "src/NullFetchVault.sol:NullFetchVault",
];
const run = spawnSync(process.execPath, [join(ROOT, "scripts", "forge.mjs"), ...forgeArgs], {
  cwd: ROOT,
  stdio: "inherit",
});
if (run.status !== 0) {
  console.error(`verify: forge verify-contract exited ${run.status}.`);
  console.error(`verify: if the match does not show up, paste the source into ${entry.explorer} by hand.`);
}
process.exit(run.status ?? 1);
