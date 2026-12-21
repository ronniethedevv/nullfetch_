// I5: no plaintext amounts in the ABI. Fails when a public integer parameter, return
// value or event field is named like money. pricePerCall is the one allowed public amount.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const OUT = "contracts/out";
const ALLOWED = new Set(["pricePerCall"]);
const MONEY = /^(amount|amounts|cap|caps|balance|balances|spent|setAside|revenue|value|values|price|total|fee|fees)$/i;
const PLAIN_INT = /^(u?int\d*)(\[\d*\])*$/;

const findings = [];

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.name.endsWith(".json")) yield path;
  }
}

function check(where, params, file, item) {
  for (const p of params ?? []) {
    if (!p.name || ALLOWED.has(p.name)) continue;
    if (PLAIN_INT.test(p.type) && MONEY.test(p.name)) {
      findings.push(`${file}: ${item} ${where} "${p.name}" is a plaintext ${p.type}`);
    }
    check(where, p.components, file, item);
  }
}

let scanned = 0;
for await (const file of walk(OUT)) {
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
  scanned += 1;
  for (const item of json.abi) {
    const label = `${item.type} ${item.name ?? ""}`.trim();
    check("input", item.inputs, file, label);
    check("output", item.outputs, file, label);
  }
}

console.log(`abi amount scan: ${scanned} artifact(s)`);

// A scan that silently found nothing would pass for the wrong reason.
const solSources = (await readdir("contracts/src", { recursive: true })).filter((f) => String(f).endsWith(".sol"));
if (solSources.length > 0 && scanned === 0) {
  console.error(`FAIL: contracts/src has ${solSources.length} source file(s) but no artifact was scanned. Run forge build first.`);
  process.exit(1);
}
if (findings.length > 0) {
  console.error("FAIL: plaintext money values in the ABI:");
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}
console.log("abi amount scan: OK");
