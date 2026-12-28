// Puts the server and everything it needs in one file, and the thread for Nym's client in a second, as the
// package that goes to npm.
//
// Not a tree of files because it is started afresh by whatever runs the agent, often through `npx`, and its
// dependencies would be fetched and read each time. The packages of this repository it uses are not
// published, so it could not list them anyway.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "dist");

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);

/** Nym's client is 28 MB and only for `--route nym`, so it is installed beside this rather than put in it. */
const NYM = "@nymproject/";

async function build(input, file) {
  const bundle = await rolldown({ input, platform: "node", external: (id) => id.startsWith(NYM) });
  return (await bundle.write({ file: join(OUT, file), codeSplitting: false, minify: false })).output;
}

const output = [
  ...(await build(join(HERE, "src", "cli.ts"), "cli.js")),
  // Loaded by its name from beside the first, as a thread. See packages/nym/src/node-driver.ts.
  ...(await build(join(ROOT, "packages", "nym", "src", "node-worker.ts"), "node-worker.js")),
];

/** The folder of the package a file belongs to. */
function packageOf(file) {
  for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
    const manifest = join(folder, "package.json");
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name !== undefined) return folder;
  }
  throw new Error(`${file} belongs to no package.`);
}

// Their code is in the file, so their licences go with it.
const used = output.flatMap(({ modules = {} }) => Object.keys(modules)).filter((id) => id.includes("node_modules"));
const notices = [...new Set(used.map(packageOf))].sort().map((folder) => {
  const { name, version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const file = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license"].find((entry) => existsSync(join(folder, entry)));
  if (file === undefined) throw new Error(`${name} has no licence file to pass on.`);
  return `${name} ${version} (${license})\n\n${readFileSync(join(folder, file), "utf8").trim()}\n`;
});
writeFileSync(join(OUT, "THIRD_PARTY_LICENSES"), notices.join(`\n${"-".repeat(80)}\n\n`));
cpSync(join(ROOT, "LICENSE"), join(OUT, "LICENSE"));
cpSync(join(HERE, "README.md"), join(OUT, "README.md"));

const { dependencies } = JSON.parse(readFileSync(join(ROOT, "packages", "nym", "package.json"), "utf8"));
const { name, version, description } = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));
const manifest = {
  name,
  version,
  description,
  license: "MIT",
  type: "module",
  bin: { [name]: "cli.js" },
  engines: { node: ">=22" },
  dependencies: Object.fromEntries(Object.entries(dependencies).filter(([id]) => id.startsWith(NYM))),
  repository: { type: "git", url: "git+https://github.com/ronniethedevv/nullfetch_.git", directory: "apps/mcp" },
  keywords: ["mcp", "api", "payments", "confidential", "bnb-chain"],
};
writeFileSync(join(OUT, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
