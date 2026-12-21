// I5: no plaintext amounts on chain.
//
// The rule is a denylist of types, not of names. Any integer that appears in a public
// function parameter, return value, event field or struct member is a finding unless a
// human has put its exact key in scripts/abi-plaintext-allowlist.json with a reason.
// Guessing from names does not work: solc leaves auto-generated getter outputs unnamed,
// so `uint64 public totalSpent` has an output with no name at all.
//
// bytes32 is deliberately not flagged: that is what an encrypted handle looks like in
// the ABI, so the two cannot be told apart here. Handles are covered by review instead.
//
// Usage: node scripts/abi-amount-scan.mjs [outDir] [srcDir] [allowlistPath]
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const OUT = process.argv[2] ?? "contracts/out";
const SRC = process.argv[3] ?? "contracts/src";
const ALLOWLIST_PATH = process.argv[4] ?? "scripts/abi-plaintext-allowlist.json";

const PLAIN_INT = /^(u?int\d*)(\[\d*\])*$/;

let allowlist = {};
try {
  allowlist = JSON.parse(await readFile(ALLOWLIST_PATH, "utf8"));
} catch {
  // No allowlist file means nothing is allowed, which is the safe default.
}
const used = new Set();
const findings = [];

async function* walkFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkFiles(path);
    else if (entry.name.endsWith(".json")) yield path;
  }
}

function check(contract, item, where, params, prefix = "") {
  (params ?? []).forEach((p, index) => {
    const path = `${prefix}${where}[${index}]`;
    if (PLAIN_INT.test(p.type)) {
      const key = `${contract}.${item}.${path}`;
      if (!key.startsWith("_") && Object.prototype.hasOwnProperty.call(allowlist, key)) {
        used.add(key);
      } else {
        const named = p.name ? `"${p.name}"` : "(unnamed)";
        findings.push(`${key}: ${named} is a plaintext ${p.type}`);
      }
    }
    if (p.components) check(contract, item, where, p.components, `${path}.`);
  });
}

let scanned = 0;
for await (const file of walkFiles(OUT)) {
  let json;
  try {
    json = JSON.parse(await readFile(file, "utf8"));
  } catch {
    continue;
  }
  if (!Array.isArray(json.abi)) continue;
  // Only this project's own sources: their compilation target is a path under src/.
  const targets = Object.keys(json.metadata?.settings?.compilationTarget ?? {});
  if (targets.length === 0 || !targets.every((t) => t.startsWith("src/"))) continue;
  // Fully qualified, e.g. src/Vault.sol:NullFetchVault, so a key is unambiguous.
  const contract = `${targets[0]}:${json.metadata.settings.compilationTarget[targets[0]]}`;
  scanned += 1;
  for (const item of json.abi) {
    if (item.type === "constructor" || item.type === "error") continue;
    const label = `${item.type}:${item.name ?? ""}`;
    check(contract, label, "input", item.inputs);
    check(contract, label, "output", item.outputs);
  }
}

console.log(`abi amount scan: ${scanned} artifact(s)`);

// A scan that silently found nothing would pass for the wrong reason.
const solSources = (await readdir(SRC, { recursive: true }).catch(() => [])).filter((f) => String(f).endsWith(".sol"));
if (solSources.length > 0 && scanned === 0) {
  console.error(
    `FAIL: ${SRC} has ${solSources.length} source file(s) but no artifact was scanned. Run forge build first.`,
  );
  process.exit(1);
}

let failed = false;

if (findings.length > 0) {
  failed = true;
  console.error("FAIL: plaintext integers in the public ABI:");
  for (const f of findings) console.error(`  ${f}`);
  console.error("");
  console.error(`If one of these is genuinely public, add its key to ${ALLOWLIST_PATH} with a reason.`);
}

// An allowlist entry that matches nothing is stale and would hide the next real finding.
const stale = Object.keys(allowlist).filter((k) => !k.startsWith("_") && !used.has(k));
if (scanned > 0 && stale.length > 0) {
  failed = true;
  console.error("FAIL: stale entries in the allowlist, remove them:");
  for (const k of stale) console.error(`  ${k}`);
}

if (failed) process.exit(1);
console.log("abi amount scan: OK");
