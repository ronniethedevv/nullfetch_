// The two invariant scanners are CI gates, so they need their own tests: a gate that
// passes everything is worse than no gate, because a green build then reads as evidence.
//
// This builds scripts/fixtures/ in a throwaway Foundry project outside the repo, then
// asserts that Bad.sol is rejected for every reason it carries and Good.sol is accepted.
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const fixtures = join(repo, "scripts", "fixtures");
const root = await mkdtemp(join(tmpdir(), "nf-scanners-"));
let failures = 0;

function buildFixtures(dir, withAst) {
  const args = [join(repo, "scripts", "forge.mjs"), "forge", "build", ...(withAst ? ["--ast"] : []), "--root", dir];
  try {
    execFileSync(process.execPath, args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    console.error(`fixture build failed in ${dir}:`);
    console.error(`${error.stdout ?? ""}${error.stderr ?? ""}`);
    throw error;
  }
}

function runScanner(script, args) {
  try {
    const stdout = execFileSync(process.execPath, [join(repo, "scripts", script), ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out: stdout };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

function expect(label, condition, detail = "") {
  if (condition) {
    console.log(`  ok    ${label}`);
  } else {
    console.error(`  FAIL  ${label}${detail ? `\n          ${detail}` : ""}`);
    failures += 1;
  }
}

try {
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "foundry.toml"),
    [
      "[profile.default]",
      'src = "src"',
      'out = "out"',
      "libs = []",
      'solc_version = "0.8.24"',
      'evm_version = "cancun"',
      `allow_paths = ["${join(repo, "node_modules")}"]`,
      "",
    ].join("\n"),
  );
  // The repo's own remappings, with ../node_modules resolved to this repo's absolute path.
  const remappings = (await readFile(join(repo, "contracts", "remappings.txt"), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => line.replace("../node_modules/", `${join(repo, "node_modules")}/`))
    .join("\n");
  await writeFile(join(root, "remappings.txt"), `${remappings}\n`);

  for (const name of ["Bad.sol", "Good.sol"]) {
    await copyFile(join(fixtures, name), join(root, "src", name));
  }
  // Under script/, so the run below also proves deploy scripts are in scope.
  await mkdir(join(root, "script"), { recursive: true });
  await copyFile(join(fixtures, "BadDeploy.s.sol"), join(root, "script", "BadDeploy.s.sol"));
  buildFixtures(root, true);

  const out = join(root, "out");
  const src = join(root, "src");

  console.log("branch check (I10)");
  const branchAll = runScanner("solidity-branch-check.mjs", [out, src]);
  expect("rejects Bad.sol", branchAll.code === 1, branchAll.out.trim());
  for (const [label, needle] of [
    ["catches the if on an unwrapped handle", "IfStatement"],
    ["catches the ternary on an unwrapped handle", "Conditional"],
    ["catches the multi-line require", "require()"],
    ["catches the while condition", "WhileStatement"],
    ["catches makePubliclyDecryptable", "makePubliclyDecryptable"],
  ]) {
    expect(label, branchAll.out.includes(needle), branchAll.out.trim());
  }
  expect("names Bad.sol, not Good.sol", branchAll.out.includes("Bad.sol") && !branchAll.out.includes("Good.sol:"));
  expect("covers script/ as well as src/", branchAll.out.includes("BadDeploy.s.sol"), branchAll.out.trim());

  // Good.sol on its own must pass.
  const goodOnly = await mkdtemp(join(tmpdir(), "nf-scanners-good-"));
  await mkdir(join(goodOnly, "src"), { recursive: true });
  await copyFile(join(root, "foundry.toml"), join(goodOnly, "foundry.toml"));
  await copyFile(join(root, "remappings.txt"), join(goodOnly, "remappings.txt"));
  await copyFile(join(fixtures, "Good.sol"), join(goodOnly, "src", "Good.sol"));
  buildFixtures(goodOnly, true);

  const branchGood = runScanner("solidity-branch-check.mjs", [join(goodOnly, "out"), join(goodOnly, "src")]);
  expect("accepts Good.sol", branchGood.code === 0, branchGood.out.trim());
  expect(
    "accepts a branch on an encrypted array's length",
    branchGood.code === 0 && !branchGood.out.includes("length"),
    branchGood.out.trim(),
  );
  expect("still catches an unwrapped handle in a condition", branchAll.out.includes("IfStatement"));

  // An artifact built without --ast must fail rather than pass silently.
  const noAst = await mkdtemp(join(tmpdir(), "nf-scanners-noast-"));
  await mkdir(join(noAst, "src"), { recursive: true });
  await copyFile(join(root, "foundry.toml"), join(noAst, "foundry.toml"));
  await copyFile(join(root, "remappings.txt"), join(noAst, "remappings.txt"));
  await copyFile(join(fixtures, "Good.sol"), join(noAst, "src", "Good.sol"));
  buildFixtures(noAst, false);
  const branchNoAst = runScanner("solidity-branch-check.mjs", [join(noAst, "out"), join(noAst, "src")]);
  expect("fails when the build carried no AST", branchNoAst.code === 1, branchNoAst.out.trim());

  console.log("abi amount scan (I5)");
  const abiBad = runScanner("abi-amount-scan.mjs", [out, src, join(fixtures, "allowlist-for-good.json")]);
  expect("rejects Bad.sol", abiBad.code === 1, abiBad.out.trim());
  for (const [label, needle] of [
    ["catches the unnamed getter output", "totalSpent.output[0]"],
    ["catches the unnamed mapping getter output", "balanceOf.output[0]"],
    ["catches an event field named amountPaid", "Charged.input[0]"],
    ["catches an event field named _amount", "Refunded.input[0]"],
    ["catches a parameter named charge", "settleRaw.input[0]"],
    ["catches an array of amounts", "creditMany.input[0]"],
  ]) {
    expect(label, abiBad.out.includes(needle), abiBad.out.trim());
  }

  const abiGood = runScanner("abi-amount-scan.mjs", [
    join(goodOnly, "out"),
    join(goodOnly, "src"),
    join(fixtures, "allowlist-for-good.json"),
  ]);
  expect("accepts Good.sol with its allowlist", abiGood.code === 0, abiGood.out.trim());

  const abiNoAllow = runScanner("abi-amount-scan.mjs", [
    join(goodOnly, "out"),
    join(goodOnly, "src"),
    "/nonexistent.json",
  ]);
  expect("rejects Good.sol with no allowlist", abiNoAllow.code === 1, abiNoAllow.out.trim());

  const staleList = join(root, "stale.json");
  await writeFile(staleList, JSON.stringify({ "src/Good.sol:Good.function:nothing.input[0]": "stale" }));
  const abiStale = runScanner("abi-amount-scan.mjs", [join(goodOnly, "out"), join(goodOnly, "src"), staleList]);
  expect("rejects a stale allowlist entry", abiStale.code === 1 && abiStale.out.includes("stale"), abiStale.out.trim());

  await rm(goodOnly, { recursive: true, force: true });
  await rm(noAst, { recursive: true, force: true });
} finally {
  await rm(root, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\nscanner self-test: ${failures} failure(s)`);
  process.exit(1);
}
console.log("\nscanner self-test: OK");
