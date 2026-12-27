// Drives the agent console in a real browser, over the real mixnet, as far as it goes without money.
//
// The session is made up here and was never approved, so the right ending is the gate's own refusal: it means the
// tunnel came up, the seller was found and a signed request got there and back. Run by the nym-smoke workflow, which
// can also narrow the runner's link first.
//
//   PAGE_URL=https://nullfetch-demo.vercel.app/agent node scripts/console-smoke.mjs
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engines = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url)("playwright-core");
// The Chrome that is installed, or Playwright's own build of the one named: chromium, firefox or webkit.
const [engine, options] =
  (process.env.BROWSER || "chrome") === "chrome"
    ? [engines.chromium, { channel: "chrome", args: ["--no-sandbox"] }]
    : [engines[process.env.BROWSER], {}];
const pageUrl = process.env.PAGE_URL;
if (!pageUrl) throw new Error("PAGE_URL is not set.");
// Options for the tunnel's setup that the page itself does not offer, to compare one setting with another.
const extra = process.env.SETUP_OPTIONS ? JSON.stringify(JSON.parse(process.env.SETUP_OPTIONS)).slice(1, -1) : "";

// The exit gateway for the first tunnel only. Given one that is known to be silent, the page should notice and move on.
const firstExit = process.env.FIRST_EXIT
  ? `...((globalThis.tunnels=(globalThis.tunnels??0)+1)===1?{preferredIpr:${JSON.stringify(process.env.FIRST_EXIT)}}:{}),`
  : "";
const injected = `${firstExit}${extra ? `${extra},` : ""}`;

const started = Date.now();
const log = (line) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}`);

// One profile for every visit, because the mixnet client keeps its identity in the browser between them, and a second
// visit with a kept identity is not the same test as a first one.
const context = await engine.launchPersistentContext(await mkdtemp(join(tmpdir(), "console-smoke-")), {
  ...options,
  viewport: { width: 1280, height: 1400 },
  deviceScaleFactor: 2,
});
if (injected) {
  await context.route("**/assets/*.js", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: body.replaceAll(/\{(?=dnsTimeoutMs:)/g, () => `{${injected}`) });
  });
}

/** Waits for the tunnel, sends, and returns what the page said. The tunnel has been asked for already. */
async function connectAndSend(page) {
  const notice = page
    .locator(".notice.ok, .notice.err")
    .filter({ hasText: /tunnel is up|did not come up|sent nothing back/i });
  await notice.first().waitFor({ timeout: 200_000 });
  log(await notice.first().innerText());
  const send = page.getByRole("button", { name: "Send a test call" });
  await send.click();
  await send.waitFor({ timeout: 200_000 });
  const answer = await page.locator(".notice").last().innerText();
  log(answer);
  return answer;
}

/** Waits with the tunnel idle, as a person reading the page would, and then asks for the two addresses. */
async function compare(page, seconds) {
  await page.waitForTimeout(seconds * 1000);
  await page.getByRole("button", { name: "Compare the two" }).click();
  const button = page.getByRole("button", { name: "Compare the two" });
  await button.waitFor({ timeout: 200_000 });
  const card = page.locator(".card", { has: button });
  // The runner's address is not a person's, and the seller's view is an exit gateway.
  log(`comparison: ${(await card.locator(".notice").innerText()).replaceAll("\n", " ")}`);
  if (process.env.SHOT) await card.screenshot({ path: process.env.SHOT });
}

/** One visit: connect, send, and say whether the gate's answer came back. */
async function visit() {
  const page = await context.newPage();
  page.on("console", (message) => log(`[page] ${message.text().replaceAll("\n", " ").slice(0, 260)}`));
  page.on("pageerror", (error) => log(`[page error] ${error.message}`));
  try {
    await page.goto(pageUrl, { waitUntil: "load", timeout: 120_000 });
    await page.locator("input[type=password]").fill(`999999999:0x${randomBytes(32).toString("hex")}`);
    if (process.env.SLOW_LINK === "true") await page.getByLabel("My connection is slow").check();
    await page
      .getByRole("button", { name: /connect/i })
      .first()
      .click();
    let answer = await connectAndSend(page);
    // What a person with a slow line would do next: turn the switch on and try again, on the same page.
    if (process.env.RECOVER === "true" && !/unknown_session/.test(answer)) {
      await page.getByLabel("My connection is slow").check();
      await page.getByRole("button", { name: "Try again" }).click();
      answer = await connectAndSend(page);
    }
    log((await page.getByText(/through the mixnet,/).allInnerTexts()).join(" "));
    log((await page.locator("dl.figures").innerText()).replaceAll("\n", " "));
    if (process.env.COMPARE_AFTER_S) await compare(page, Number(process.env.COMPARE_AFTER_S));
    return /unknown_session/.test(answer);
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    return false;
  } finally {
    await page.close();
  }
}

const results = [];
for (let count = 1; count <= Number(process.env.VISITS ?? "1"); count += 1) {
  log(`visit ${count}`);
  results.push(await visit());
  log(`visit ${count}: ${results.at(-1) ? "PASS" : "FAIL"}`);
}
await context.close();
process.exit(results.every(Boolean) ? 0 : 1);
