import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_REQUEST_AGE_SECONDS, NF_REQUEST_TYPES } from "../../../packages/client/src/sign.ts";
import { SECTIONS } from "../src/landing/Landing.tsx";
import { ATTACKS, ATTACK_RUN } from "../src/lib/evidence.ts";
import { ROUTES } from "../src/lib/route.ts";
import { clientSnippet } from "../src/lib/session-key.ts";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const REPO = join(WEB, "../..");
const read = (path: string): string => readFileSync(path, "utf8");

/** Every module `entry` pulls in statically, as paths in the repository and as bare package names. */
function staticImports(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    if (!/\.tsx?$/.test(file)) return;
    // `import type` is erased and `import(...)` is a separate download, so neither counts.
    for (const [, name] of read(file).matchAll(/^(?:import|export)\s(?!type\b)(?:[^;]*?\sfrom\s)?"([^"]+)";/gm)) {
      if (name === undefined) continue;
      if (name.startsWith(".")) visit(resolve(dirname(file), name));
      else packages.add(name);
    }
  };
  visit(entry);
  return { files, packages };
}

describe("what the landing page downloads", () => {
  it("has no wallet, chain or FHE code in it", () => {
    const { files, packages } = staticImports(join(WEB, "src/main.tsx"));
    // Proof that the walk got somewhere, or an empty list would pass.
    expect(files).toContain(join(WEB, "src/landing/ReaderPanel.tsx"));
    expect(files).not.toContain(join(WEB, "src/AppShell.tsx"));
    expect([...packages].sort()).toEqual(["react", "react-dom/client"]);
  });

  it("finds them when they are there, so the test above can fail", () => {
    const { packages } = staticImports(join(WEB, "src/AppShell.tsx"));
    expect(packages).toContain("wagmi");
    expect(packages).toContain("@zama-fhe/react-sdk");
  });

  it("ships the fonts the stylesheet names, because the policy allows no other origin", () => {
    const css = read(join(WEB, "src/styles.css"));
    const fonts = [...css.matchAll(/url\("(\.\/fonts\/[^"]+)"\)/g)].map(([, path]) => path ?? "");
    expect(fonts).toHaveLength(2);
    for (const font of fonts) expect(existsSync(join(WEB, "src", font)), font).toBe(true);
    for (const page of ["index.html", "agent.html"]) {
      const preloads = [...read(join(WEB, page)).matchAll(/href="\/(src\/fonts\/[^"]+)"/g)].map(
        ([, path]) => path ?? "",
      );
      expect(preloads).toHaveLength(1);
      expect(existsSync(join(WEB, preloads[0] ?? "")), page).toBe(true);
    }
  });
});

describe("the sections", () => {
  // `#how` is a route on this site, so a section with that id would open the app instead.
  it("have ids no route answers to", () => {
    for (const { id } of SECTIONS) expect(ROUTES as readonly string[]).not.toContain(id);
  });
});

describe("the attack run it quotes", () => {
  const record = read(join(REPO, "docs/live-attacks.md"));

  it("matches the record's totals", () => {
    const rows = record.split("\n").filter((line) => /^\| A\d+ /.test(line));
    expect(rows).toHaveLength(ATTACK_RUN.tried);
    expect(rows.filter((row) => /\/tx\/0x[0-9a-f]{64}/.test(row))).toHaveLength(ATTACK_RUN.mined);
    expect(record).toContain(`**Broke a rule: ${ATTACK_RUN.brokeARule}.`);
    const built = /Built (\d{4}-\d{2}-\d{2})/.exec(record)?.[1] ?? "";
    const date = new Date(`${built}T00:00:00Z`);
    expect(date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })).toBe(
      ATTACK_RUN.date,
    );
  });

  it("links each attack to the transaction the record gives for that error", () => {
    for (const attack of ATTACKS) {
      const row = record.split("\n").find((line) => line.startsWith("| A") && line.includes(attack.tx));
      expect(row, attack.tried).toBeDefined();
      expect(row).toContain(attack.error);
    }
    expect(new Set(ATTACKS.map((attack) => attack.tx)).size).toBe(ATTACKS.length);
  });
});

describe("the code it shows", () => {
  // The panels are cut down to fit, so they are written out rather than generated. Every option in
  // them still has to be one the gate takes or the client snippet uses.
  it("uses only options that exist", () => {
    const page = read(join(WEB, "src/landing/Landing.tsx"));
    const vault = "0xA75A504Fa387087eb923911c954BEF3EfbA9B207" as const;
    const gate = read(join(REPO, "packages/gate/src/gate.ts"));
    const [, gateOptions] = /export interface GateOptions \{(.*?)\n\}/s.exec(gate) ?? [];
    const full = gateOptions + clientSnippet({ chainId: 97, vault, endpoint: "https://api.example.com" });
    const shown = [...page.matchAll(/\{`([^`]*)`\}/g)].map(([, code]) => code).join("\n");
    const options = [...shown.matchAll(/^ {2}(\w+)(?::[^\n]*)?,$/gm)].map(([, name]) => name ?? "");
    expect(options).toEqual(expect.arrayContaining(["chainId", "publicOrigin", "sessions", "statePath", "session"]));
    for (const option of options) expect(full, option).toMatch(new RegExp(`^ {2}${option}\\b`, "m"));
    expect(page).toContain("const gate = await <b>createGate</b>");
  });
});

describe("the limits the call diagram states", () => {
  const diagram = read(join(WEB, "src/components/CallTrack.tsx"));

  it("a signature good for up to a minute", () => {
    expect(diagram).toContain("up to a\n            minute");
    expect(MAX_REQUEST_AGE_SECONDS).toBe(60);
  });

  it("every field that is signed", () => {
    const named: Record<string, string> = {
      origin: "Origin",
      sessionId: "session",
      method: "method",
      path: "path",
      contentType: "content type",
      bodyHash: "body",
      ts: "timestamp",
      nonce: "nonce",
    };
    const line = /<dd>(Origin, chain, vault[^<]*)<\/dd>/.exec(diagram)?.[1] ?? "";
    for (const { name } of Object.values(NF_REQUEST_TYPES).flat()) {
      expect(named[name], `${name} is signed and the page has no word for it`).toBeDefined();
      expect(line).toContain(named[name]);
    }
  });

  it("the batch size the vault enforces", () => {
    expect(diagram).toContain("batches of up to 12 sessions");
    const vault = read(join(REPO, "contracts/src/NullFetchVault.sol"));
    expect(vault).toMatch(/MAX_BATCH = 12;/);
  });
});
