import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The writing rules, checked over the files rather than over one copy module.
 *
 * Two em dashes shipped in this app's page titles while three separate tests asserted that the
 * copy had none: they were in `App.tsx` and `agent.html`, which no copy test reaches. A rule that
 * only holds where someone remembered to assert it is not a rule, so this walks the source.
 */
const ROOT = new URL("..", import.meta.url).pathname;

function filesUnder(directory: string, extensions: readonly string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...filesUnder(path, extensions));
      continue;
    }
    if (extensions.some((extension) => entry.name.endsWith(extension))) found.push(path);
  }
  return found;
}

const SOURCES = [
  ...filesUnder(join(ROOT, "src"), [".ts", ".tsx", ".css"]),
  ...filesUnder(join(ROOT, "api"), [".ts"]),
  // Only the HTML at the app root. `dist` is a build output and `node_modules` is not ours.
  ...readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
    .map((entry) => join(ROOT, entry.name)),
];

describe("the web app's own text", () => {
  it("has files to check at all, so a broken walk cannot pass by finding nothing", () => {
    expect(SOURCES.length).toBeGreaterThan(20);
  });

  it("contains no em dash, anywhere, including page titles and comments", () => {
    const offenders = SOURCES.filter((path) => readFileSync(path, "utf8").includes("\u2014"));
    expect(offenders.map((path) => path.slice(ROOT.length))).toEqual([]);
  });

  // Straight quotes everywhere in source. In JSX an apostrophe has to be written `&apos;` or
  // `&rsquo;`, and mixing the two produced visibly different apostrophes on the same screen.
  it("uses one kind of apostrophe in JSX, not two", () => {
    const offenders = SOURCES.filter((path) => path.endsWith(".tsx") && readFileSync(path, "utf8").includes("&rsquo;"));
    expect(offenders.map((path) => path.slice(ROOT.length))).toEqual([]);
  });
});
