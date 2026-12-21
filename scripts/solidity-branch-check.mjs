// I10: never branch on an encrypted value, and never decrypt to steer control flow.
//
// This walks the solc AST, so it needs `forge build --ast`. It fails loudly when an
// artifact has no AST rather than passing for the wrong reason.
//
// What the type system already does for us: solc rejects `if (someEbool)` outright
// ("Type ebool is not implicitly convertible to expected type bool"), so the literal
// form of I10 cannot compile. This check covers the forms that do compile:
//
//   1. unwrapping a handle to bytes32 and branching on that, which leaks value equality
//      because equal handles always point to equal plaintexts;
//   2. branching on a value that was publicly decrypted and brought back on chain;
//   3. calling makePubliclyDecryptable or a delegation helper at all, which would make
//      a number readable by someone the "who can decrypt" table does not list.
//
// Usage: node scripts/solidity-branch-check.mjs [outDir] [srcDir] [scriptDir]
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const OUT = process.argv[2] ?? "contracts/out";
const SRC = process.argv[3] ?? "contracts/src";
const SCRIPT_DIR = process.argv[4] ?? "contracts/script";

// Deploy and seeding scripts are checked too. None of them touches an encrypted value today, and
// this is what keeps it that way: a script runs with a real key against a real chain, so a branch
// on a handle there would leak exactly as much as one in the contract. Tests are not checked:
// reading a plaintext is what a test is for.
const SCANNED_PREFIXES = ["src/", "script/"];

// User-defined value types from @fhevm/solidity. A typeString naming one of these is encrypted.
const ENCRYPTED_TYPE = /\b(ebool|euint\d+|eaddress|externalE(bool|uint\d+|address))\b/;

// Calls that take an encrypted handle but return public metadata about it, not its value.
// Branching on these is correct and expected: whether a handle exists, and who may use it,
// are public facts. Their arguments are not inspected.
/// True when a subtree holds a function call, so a `.length` base cannot be skipped blindly.
function containsCall(node) {
  if (!node || typeof node !== "object") return false;
  if (node.nodeType === "FunctionCall") return true;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      if (value.some(containsCall)) return true;
    } else if (value && typeof value === "object" && containsCall(value)) {
      return true;
    }
  }
  return false;
}

const METADATA_CALLS = new Set([
  "isInitialized",
  "isSenderAllowed",
  "isAllowed",
  "isPubliclyDecryptable",
]);

// Calls that reveal a number to someone the "who can decrypt" table does not list.
// If one of these is ever genuinely needed, change the table first, then this list.
const REVEALING_CALLS = new Set([
  "makePubliclyDecryptable",
  "decrypt",
  "delegateForUserDecryption",
  "delegateAccount",
]);

const CONDITIONALS = {
  IfStatement: "condition",
  WhileStatement: "condition",
  DoWhileStatement: "condition",
  ForStatement: "condition",
  Conditional: "condition",
};

const findings = [];
let scanned = 0;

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

function typeStringOf(node) {
  return node?.typeDescriptions?.typeString ?? "";
}

// Collect every reason a condition expression is not safe to branch on.
function unsafeReasons(node, reasons = []) {
  if (Array.isArray(node)) {
    for (const child of node) unsafeReasons(child, reasons);
    return reasons;
  }
  if (!node || typeof node !== "object") return reasons;

  // FHE.isSenderAllowed(x) and friends: public metadata, so stop here.
  if (node.nodeType === "FunctionCall") {
    const callee = node.expression ?? {};
    if (callee.nodeType === "MemberAccess" && METADATA_CALLS.has(callee.memberName)) return reasons;
  }

  // `encryptedArray.length` is the array's length, which is public, so stop before the base
  // expression's encrypted element type is read as a branch on a secret. Only `length`, and only
  // when the base holds no call: a revealing call inside it still has to be walked. Any other
  // member of an encrypted value, such as `session.spent`, still counts.
  if (node.nodeType === "MemberAccess" && node.memberName === "length" && !containsCall(node.expression)) {
    return reasons;
  }

  if (node.nodeType === "MemberAccess" && node.memberName === "unwrap") {
    // euint64.unwrap(x) has the type "function (euint64) pure returns (bytes32)".
    if (ENCRYPTED_TYPE.test(typeStringOf(node))) {
      reasons.push("unwraps an encrypted handle to bytes32");
    }
  }
  if (ENCRYPTED_TYPE.test(typeStringOf(node)) && node.nodeType !== "MemberAccess") {
    reasons.push(`reads an encrypted value (${typeStringOf(node)})`);
  }
  if (node.nodeType === "MemberAccess" && REVEALING_CALLS.has(node.memberName)) {
    reasons.push(`calls ${node.memberName}`);
  }

  for (const value of Object.values(node)) unsafeReasons(value, reasons);
  return reasons;
}

function walkAst(node, file, sourceName) {
  if (Array.isArray(node)) {
    for (const child of node) walkAst(child, file, sourceName);
    return;
  }
  if (!node || typeof node !== "object") return;

  const conditionKey = CONDITIONALS[node.nodeType];
  if (conditionKey && node[conditionKey]) {
    const reasons = [...new Set(unsafeReasons(node[conditionKey]))];
    if (reasons.length > 0) {
      findings.push(`${sourceName} (${node.src}): ${node.nodeType} ${reasons.join("; ")}`);
    }
  }

  if (node.nodeType === "FunctionCall") {
    const callee = node.expression ?? {};
    const name = callee.nodeType === "Identifier" ? callee.name : callee.memberName;
    if (name === "require" || name === "assert") {
      const reasons = [...new Set(unsafeReasons(node.arguments?.[0]))];
      if (reasons.length > 0) {
        findings.push(`${sourceName} (${node.src}): ${name}() ${reasons.join("; ")}`);
      }
    }
    if (callee.nodeType === "MemberAccess" && REVEALING_CALLS.has(callee.memberName)) {
      findings.push(`${sourceName} (${node.src}): calls ${callee.memberName}, which reveals a value`);
    }
  }

  for (const value of Object.values(node)) walkAst(value, file, sourceName);
}

let artifactsWithoutAst = 0;
for await (const file of walkFiles(OUT)) {
  let json;
  try {
    json = JSON.parse(await readFile(file, "utf8"));
  } catch {
    continue;
  }
  const targets = Object.keys(json.metadata?.settings?.compilationTarget ?? {});
  if (targets.length === 0 || !targets.every((t) => SCANNED_PREFIXES.some((p) => t.startsWith(p)))) continue;
  if (!json.ast) {
    artifactsWithoutAst += 1;
    continue;
  }
  scanned += 1;
  walkAst(json.ast, file, json.ast.absolutePath ?? targets[0]);
}

console.log(`solidity branch check: ${scanned} source file(s)`);

const solSources = (
  await Promise.all(
    [SRC, SCRIPT_DIR].map((dir) => readdir(dir, { recursive: true }).catch(() => [])),
  )
).flat().filter((f) => String(f).endsWith(".sol"));
if (solSources.length > 0 && scanned === 0) {
  console.error(
    `FAIL: ${SRC} and ${SCRIPT_DIR} hold ${solSources.length} source file(s) but no AST was scanned` +
      (artifactsWithoutAst > 0
        ? ` (${artifactsWithoutAst} artifact(s) had no "ast" key). Build with: forge build --ast`
        : ". Run forge build --ast first."),
  );
  process.exit(1);
}

if (findings.length > 0) {
  console.error("FAIL: branch on an encrypted value, or a call that reveals one:");
  for (const f of [...new Set(findings)]) console.error(`  ${f}`);
  process.exit(1);
}
console.log("solidity branch check: OK");
