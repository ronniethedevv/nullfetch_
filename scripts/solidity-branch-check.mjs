// I10: never branch on an encrypted value, and never decrypt to steer control flow.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOTS = ["contracts/src"];
const ENCRYPTED = /\b(e?bool|euint\d+|eaddress)\b/;
const BRANCH = /^\s*(if|while)\s*\(|^\s*require\s*\(|^\s*assert\s*\(/;

const findings = [];

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.name.endsWith(".sol")) yield path;
  }
}

for (const root of ROOTS) {
  let entries;
  try {
    entries = walk(root);
  } catch {
    continue;
  }
  for await (const file of entries) {
    const text = await readFile(file, "utf8");
    const names = new Set();
    for (const m of text.matchAll(/\b(ebool|euint\d+|eaddress)\s+(?:memory\s+|storage\s+|calldata\s+)?(\w+)/g)) {
      names.add(m[2]);
    }
    text.split("\n").forEach((line, i) => {
      if (!BRANCH.test(line)) return;
      const usesEncryptedName = [...names].some((n) => new RegExp(`\\b${n}\\b`).test(line));
      if (usesEncryptedName || ENCRYPTED.test(line)) {
        findings.push(`${file}:${i + 1}: ${line.trim()}`);
      }
    });
  }
}

if (findings.length > 0) {
  console.error("FAIL: possible branch on an encrypted value:");
  for (const f of findings) console.error(`  ${f}`);
  process.exit(1);
}
console.log("solidity branch check: OK");
