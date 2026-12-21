// Runs Foundry and actually fails when Foundry fails.
//
// The @foundry-rs/forge npm package (1.7.1) ships bin.mjs, which spawns the real binary
// with stdio inherit but never listens for its exit, so the wrapper process always exits 0.
// A compile error, a failing test and a passing test are indistinguishable to any caller.
// Verified in this environment: the wrapper returns 0 for a syntax error, the platform
// binary at the same version returns 1.
//
// So: find the platform binary if the thing on PATH is that shim, and forward the exit code.
// On a machine with a real forge on PATH (CI via foundry-rs/foundry-toolchain, or a rustup
// install) this is a pass-through.
//
// Usage: node scripts/forge.mjs <tool> [args...]   e.g. node scripts/forge.mjs build --ast
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const [tool, ...args] = process.argv.slice(2);
if (!tool) {
  console.error("usage: node scripts/forge.mjs <forge|cast|anvil> [args...]");
  process.exit(2);
}

function onPath(name) {
  try {
    return execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

function isNodeShim(path) {
  try {
    return readFileSync(path, "utf8").slice(0, 200).includes("node");
  } catch {
    return false;
  }
}

// The platform package sits beside the wrapper, e.g.
// .../@foundry-rs/forge/node_modules/@foundry-rs/forge-linux-amd64/bin/forge
function platformBinaryNear(shimPath) {
  const base = dirname(realpathSync(shimPath));
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch] ?? process.arch;
  const names = [`${tool}-${process.platform}-${arch}`, `${tool}-${process.platform}`];
  for (const dir of [base, join(base, "..")]) {
    for (const name of names) {
      const candidate = join(dir, "node_modules", "@foundry-rs", name, "bin", tool);
      if (existsSync(candidate)) return candidate;
    }
    const fallback = join(dir, "dist", tool);
    if (existsSync(fallback)) return fallback;
  }
  return null;
}

let binary = onPath(tool);
if (!binary) {
  console.error(`${tool} is not on PATH. Install Foundry, or run: npm i -g @foundry-rs/${tool}`);
  process.exit(127);
}
if (isNodeShim(binary)) {
  const real = platformBinaryNear(binary);
  if (real) {
    binary = real;
  } else {
    console.error(`warning: ${binary} looks like the npm shim and no platform binary was found beside it.`);
    console.error("warning: Foundry's exit code may be lost, so a failing build or test could report success.");
  }
}

const child = spawn(binary, args, { stdio: "inherit" });
child.on("error", (error) => {
  console.error(`failed to run ${binary}: ${error.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
