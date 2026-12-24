import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent } from "../src/agent.ts";
import { openTotals } from "../src/totals.ts";
import type { Totals } from "../src/totals.ts";
import { agentWith, listen, listing, sellerFor, stopServers, temporaryHome } from "./helpers.ts";
import type { Handler } from "./helpers.ts";

afterEach(stopServers);

const ok: Handler = (_request, response) => void response.end("fine");

/** What the first part of an answer says about the call. */
async function said(agent: Agent, api: bigint, path = "/"): Promise<string> {
  const [facts] = await agent.call({ api, path });
  return (facts as { text: string }).text;
}

/** An address on this machine where nothing answers. */
async function nobody(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

/** An approved agent and a real gate, which sells a route at 1 and one at 5. */
async function ready(handler: Handler = ok, totals?: Partial<Totals>) {
  const home = await temporaryHome();
  const books = { ...openTotals(join(home, "calls")), ...totals };
  const set = await agentWith({ totals: books });
  const seller = await sellerFor(set.vault, 1n, handler, { routes: ["GET /*", "GET /dear x5"] });
  await set.approve(1n);
  await seller.gate.refresh();
  return { ...set, seller, totals: books, folder: join(home, "calls") };
}

describe("the running total of an approval", () => {
  it("adds up what the seller said each call cost, and comes to what the seller will take", async () => {
    const { agent, seller } = await ready();

    expect(await said(agent, 1n)).toContain("It cost 0.001 cUSDC. This approval has cost 0.001 cUSDC so far.");
    expect(await said(agent, 1n, "/dear")).toContain("It cost 0.005 cUSDC. This approval has cost 0.006 cUSDC so far.");
    await said(agent, 1n);

    expect(await agent.status()).toContain("Charged so far: 0.007 cUSDC, for 3 calls.");
    expect(seller.owed(1n)).toBe(7_000n);
  });

  it("is still there for the next agent that uses the folder", async () => {
    const { agent, keys, vault, folder } = await ready();
    await said(agent, 1n);

    const later = await agentWith({ keys, vault, totals: openTotals(folder) });

    expect(await said(later.agent, 1n)).toContain("This approval has cost 0.002 cUSDC so far.");
  });

  it("is kept for each approval by itself", async () => {
    const { agent, vault, approve } = await ready();
    const other = await sellerFor(vault, 2n, ok);
    await approve(2n);
    await other.gate.refresh();
    await said(agent, 1n);
    await said(agent, 1n);
    await said(agent, 2n);

    const status = await agent.status();

    expect(status).toMatch(/^#1 .*Charged so far: 0.002 cUSDC, for 2 calls\.$/m);
    expect(status).toMatch(/^#2 .*Charged so far: 0.001 cUSDC, for 1 call\.$/m);
  });

  it("starts at nothing, and says how to check it", async () => {
    const { agent } = await ready();

    const status = await agent.status();

    expect(status).toContain("No charges counted so far.");
    expect(status).toMatch(/what was really taken/);
  });

  it("is not raised by a free answer, a refusal, the gate's own pages or a call that never left", async () => {
    const { agent, seller, totals, vault, approve } = await ready((_request, response) => {
      response.writeHead(404).end();
    });
    vault.listed.push(listing(2n, await nobody()));
    await approve(2n);

    expect(await said(agent, 1n)).toContain("It was free.");
    expect(await said(agent, 1n, "/nf/info")).toContain("It was free.");
    expect(await said(agent, 1n, `${seller.url}/nf/info`)).toContain("It was free.");
    await expect(agent.call({ api: 1n, path: "/", method: "DELETE" })).rejects.toThrow(/Nothing was charged/);
    await expect(agent.call({ api: 1n, path: "https://elsewhere.example.com/" })).rejects.toThrow(/Nothing was sent/);
    await expect(agent.call({ api: 2n, path: "/" })).rejects.toThrow(/could not be reached/);

    expect(await totals.read(1n)).toEqual({ calls: 0, units: 0n, unclear: 0 });
    expect(await totals.read(2n)).toEqual({ calls: 0, units: 0n, unclear: 0 });
  });
});

describe("a call that may or may not have been charged", () => {
  it.each<[string, Handler]>([
    ["never answered", (request) => void request.socket.destroy()],
    ["answered by something in between", (_request, response) => void response.writeHead(504).end("Gateway Timeout")],
    // A gate always says. An answer that leaves it out may be hiding it, so it is not called free.
    ["answered with no word on what it cost", (_request, response) => void response.end("fine")],
  ])("is counted apart when it is %s", async (_, handler) => {
    const { agent, vault, totals, approve } = await agentWith();
    const seller = await listen();
    seller.use(handler);
    vault.listed.push(listing(1n, seller.url));
    await approve(1n);

    const told = await said(agent, 1n).catch((error: Error) => error.message);

    expect(told).toMatch(/may still have reached it|It is not clear whether it was charged/);
    expect(await totals.read(1n)).toEqual({ calls: 0, units: 0n, unclear: 1 });
    expect(await agent.status()).toContain("1 call got no clear answer and may have been charged.");
  });

  // The seller has said by then what the call costs, and gives it back.
  it("is counted apart when the API breaks off before the end of its answer", async () => {
    const { agent, seller, totals } = await ready((_request, response) => {
      response.write("the first half");
      setTimeout(() => response.destroy(), 50);
    });

    const [facts, answer] = await agent.call({ api: 1n, path: "/dear" });

    expect((facts as { text: string }).text).toContain("It is not clear whether it was charged.");
    expect((answer as { text: string }).text).toBe("the first half\n(The answer broke off here.)");
    expect(await totals.read(1n)).toEqual({ calls: 0, units: 0n, unclear: 1 });
    expect(seller.owed(1n)).toBe(0n);
  });

  it("is free when a free answer breaks off", async () => {
    const { agent, totals } = await ready((_request, response) => {
      response.writeHead(404).write("the first half");
      setTimeout(() => response.destroy(), 50);
    });

    expect(await said(agent, 1n)).toContain("It was free.");
    expect(await totals.read(1n)).toEqual({ calls: 0, units: 0n, unclear: 0 });
  });

  it("is counted in full when only the start of a long answer is read", async () => {
    const { agent, seller, totals } = await ready(
      (_request, response) => void response.end(Buffer.alloc(9_000_000, "a")),
    );

    await said(agent, 1n, "/dear");

    expect(await totals.read(1n)).toEqual({ calls: 1, units: 5n, unclear: 0 });
    await expect.poll(() => seller.owed(1n)).toBe(5_000n);
  });

  it("is on record before it is sent, in case this process does not live to hear the answer", async () => {
    const seen: number[] = [];
    const book: { totals?: Totals } = {};
    const { agent, totals } = await ready((_request, response) => {
      void book.totals?.read(1n).then(({ unclear }) => {
        seen.push(unclear);
        response.end("fine");
      });
    });
    book.totals = totals;

    await said(agent, 1n);

    expect(seen).toEqual([1]);
    expect((await totals.read(1n)).unclear).toBe(0);
  });

  it("is added to a total that is known", async () => {
    const { agent, totals } = await ready();
    await said(agent, 1n);
    await totals.sent(1n);
    await totals.sent(1n);

    expect(await agent.status()).toContain(
      "Charged so far: 0.001 cUSDC, for 1 call. 2 other calls got no clear answer and may have been charged.",
    );
  });
});

describe("the file it is kept in", () => {
  it("loses nothing when two agents add to it at once", async () => {
    const folder = join(await temporaryHome(), "calls");
    const agents = [openTotals(folder), openTotals(folder)];

    await Promise.all(
      agents.flatMap((totals) =>
        Array.from({ length: 200 }, async () => {
          await totals.sent(1n);
          await totals.cost(1n, 3n);
        }),
      ),
    );

    expect(await openTotals(folder).read(1n)).toEqual({ calls: 400, units: 1_200n, unclear: 0 });
  });

  it("is for this user alone, and says nothing about what was asked", async () => {
    const { agent, folder } = await ready();
    await said(agent, 1n, "/private?q=secret");

    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect((await stat(join(folder, "1"))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(folder, "1"), "utf8")).toBe("sent\n1\n");
  });

  it("does not stop a call when it cannot be written, and says that the total is short", async () => {
    const broken = (): Promise<void> => Promise.reject(new Error("no space left on device"));
    const { agent, seller } = await ready(ok, { sent: broken, cost: broken });

    expect(await said(agent, 1n)).toContain("It cost 0.001 cUSDC. It could not be added to the running total.");
    expect(seller.received).toHaveLength(1);
  });

  it("does not hide the approvals when it cannot be read", async () => {
    const { agent } = await ready(ok, { read: () => Promise.reject(new Error("permission denied")) });

    expect(await agent.status()).toMatch(/^#1 .*approved until.*Its running total could not be read\.$/m);
  });

  it("is not taken for an empty one when it cannot be read", async () => {
    const folder = join(await temporaryHome(), "calls");
    await mkdir(join(folder, "1"), { recursive: true });

    await expect(openTotals(folder).read(1n)).rejects.toThrow();
    expect(await openTotals(folder).read(2n)).toEqual({ calls: 0, units: 0n, unclear: 0 });
  });

  it("can hold a cost for a call that was not noted, or a line cut short", async () => {
    const folder = join(await temporaryHome(), "calls");
    const totals = openTotals(folder);
    await totals.cost(1n, 2n);
    await appendFile(join(folder, "1"), "se");

    expect(await totals.read(1n)).toEqual({ calls: 1, units: 2n, unclear: 0 });
  });
});
