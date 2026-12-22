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
  process.exit(run.status ?? 1);
}

// Ask Sourcify what it actually stored, rather than taking the exit code for the answer.
//
// The README claims an exact match, and until now that claim rested on a human reading `Status:
// exact_match` off the terminal. A partial match, where the bytecode agrees but the metadata hash
// does not, is a different and much weaker statement: it does not establish that this source built
// this contract. Whether forge distinguishes the two in its exit code is not something this script
// should be betting a published claim on, so it checks the end state itself.
if (verifier === "sourcify") {
  const url = `https://sourcify.dev/server/v2/contract/${CHAIN_ID}/${entry.vault}`;
  let body;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Sourcify answered ${response.status}`);
    body = await response.json();
  } catch (error) {
    console.error(`verify: could not confirm the match type at ${url}: ${error.message}`);
    console.error("verify: forge reported success, but this run did not establish an exact match.");
    process.exit(1);
  }

  console.log(
    `verify: Sourcify reports match=${body.match}, creation=${body.creationMatch}, runtime=${body.runtimeMatch}`,
  );
  if (body.match !== "exact_match" || body.creationMatch !== "exact_match" || body.runtimeMatch !== "exact_match") {
    console.error("verify: that is not an exact match on both creation and runtime bytecode.");
    console.error("verify: do not describe this deployment as an exact match until it is one.");
    process.exit(1);
  }
  console.log("verify: exact match on both creation and runtime bytecode.");
}

process.exit(0);
