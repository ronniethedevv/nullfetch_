// Opens every page of the web app in one browser engine, at a laptop's width and at a phone's, and then encrypts an
// approval in it, which is the heaviest thing the app asks of a browser.
//
// Nothing is paid or signed. The wallet is a stand-in that says no to whatever it is asked to send: being asked is the
// proof that the amounts were encrypted and that the contract would take them. Run by the nym-smoke workflow for
// Firefox and for WebKit, which is Safari's engine.
//
//   PAGE_URL=https://nullfetch-demo.vercel.app/agent BROWSER=firefox node scripts/pages-smoke.mjs
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const engines = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)("playwright-core");
if (!process.env.PAGE_URL) throw new Error("PAGE_URL is not set.");
const name = process.env.BROWSER || "chromium";
const { origin, pathname } = new URL(process.env.PAGE_URL);
const shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });

const PAGES = [
  ...["", "how", "privacy", "privacy/network", "privacy/limits", "privacy/attacks", "providers", "providers?api=1"],
  ...["buyer", "buyer/approve", "buyer/money", "buyer/routing", "seller", "seller/add", "seller/gate", "seller/refund"],
].map((route) => `/#/${route}`);
PAGES.push(pathname);

const started = Date.now();
const log = (line) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}`);
const wrong = [];

const browser = await engines[name].launch();
log(`${name} ${browser.version()}`);

/** What the page complained about. The Zama SDK tries a `data:` address that the site's policy refuses, harmlessly. */
function complaints(page) {
  const heard = [];
  page.on("pageerror", (error) => heard.push(error.message.slice(0, 200)));
  page.on("console", (message) => {
    if (message.type() === "error" && !/data:|YQ==/.test(message.text())) heard.push(message.text().slice(0, 200));
  });
  return heard;
}

/** One page at one size: it has something on it, fits, and complains about nothing. */
async function open(context, width, path) {
  const page = await context.newPage();
  const heard = complaints(page);
  await page.goto(origin + path, { waitUntil: "load" });
  // What is read from the chain can take a few seconds, and what goes wrong goes wrong in the first few.
  const filled = () => (document.querySelector("main") ?? document.body).innerText.split(/\s+/).length > 20;
  const [read] = await Promise.all([
    page.waitForFunction(filled, undefined, { timeout: 20_000 }).then(
      () => true,
      () => false,
    ),
    page.waitForTimeout(3000),
  ]);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const problems = [
    ...(read ? [] : ["next to nothing on it after 20 seconds"]),
    ...(over > 0 ? [`scrolls ${over} px sideways`] : []),
    ...heard,
  ];
  log(`${String(width).padStart(4)}  ${path.padEnd(20)} ${problems.length === 0 ? "ok" : problems.join(" | ")}`);
  if (problems.length > 0) wrong.push(`${path} at ${width}`);
  if (shots) {
    const file = `${width}-${path.replaceAll(/\W+/g, "-").replaceAll(/^-|-$/g, "") || "home"}.png`;
    await page.screenshot({ path: join(shots, file), fullPage: true });
  }
  await page.close();
}

async function everyPage(width, height) {
  const context = await browser.newContext({ viewport: { width, height } });
  // A few at a time: a runner has two cores, and a page that waits for its turn looks like a slow page.
  for (let at = 0; at < PAGES.length; at += 6) {
    await Promise.all(PAGES.slice(at, at + 6).map((path) => open(context, width, path)));
  }
  await context.close();
}

await everyPage(1280, 800);
await everyPage(390, 844);

// The approval. The page lets only a buyer with a balance ask for one, so the stand-in speaks for one that has it: the
// buyer in the README's receipts. An address is public, and nothing here holds its key.
const BUYER = "0x558dE301eAf2E06f8e3E96723b09d19560A93837";
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const heard = complaints(page);
await page.addInitScript((account) => {
  const answers = { eth_chainId: "0x61", net_version: "97", eth_accounts: [account], eth_requestAccounts: [account] };
  window.asked = [];
  window.ethereum = {
    on() {},
    removeListener() {},
    async request({ method }) {
      window.asked.push(method);
      if (method in answers) return answers[method];
      if (method.startsWith("wallet_")) return [];
      throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    },
  };
}, BUYER);
await page.goto(`${origin}/#/buyer/approve?api=1`, { waitUntil: "load" });
await page.getByRole("button", { name: "Connect wallet" }).first().click();
await page.getByLabel("Cap in cUSDC").fill("0.02");
const pressed = Date.now();
await page.locator("main").getByRole("button", { name: "Approve", exact: true }).click();
const asked = await page
  .waitForFunction(() => window.asked.includes("eth_sendTransaction"), undefined, { timeout: 150_000 })
  .then(() => true)
  .catch(() => false);
await page.waitForTimeout(500);
const said = (await page.locator(".notice.err").allInnerTexts()).join(" | ");
if (shots) await page.screenshot({ path: join(shots, "approval.png"), fullPage: true });
log(
  `approval: ${asked ? `encrypted, and the wallet asked, after ${Date.now() - pressed} ms` : "NOT ENCRYPTED"}. ${said}`,
);
if (!asked) wrong.push(`the approval (${heard.join(" | ")})`);

await browser.close();
log(wrong.length === 0 ? "PASS" : `FAIL: ${wrong.join(", ")}`);
process.exit(wrong.length === 0 ? 0 : 1);
