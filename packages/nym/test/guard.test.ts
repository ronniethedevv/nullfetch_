import { describe, expect, it, vi } from "vitest";
import { isNymError } from "../src/errors.ts";
import { installLeakGuard } from "../src/guard.ts";
import type { LeakGuardTarget } from "../src/guard.ts";

class FakeXhr {
  public opened: Array<[string, string]> = [];
  public open(method: string, url: string | URL): void {
    this.opened.push([method, String(url)]);
  }
}

function target(): LeakGuardTarget & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (async (input: string | URL | Request) => {
      calls.push(typeof input === "object" && "url" in input ? input.url : String(input));
      return new Response("direct");
    }) as typeof globalThis.fetch,
    XMLHttpRequest: FakeXhr as unknown as typeof XMLHttpRequest,
  };
}

describe("the browser leak guard", () => {
  it("refuses a direct fetch to a routed host", async () => {
    const page = target();
    const guard = installLeakGuard(page, { routedHosts: ["gate.example.com"] });

    await expect(page.fetch("https://gate.example.com/rpc")).rejects.toSatisfy((error: unknown) =>
      isNymError(error, "bypass_detected"),
    );

    expect(page.calls.length).toBe(0);
    expect(guard.blocked()).toEqual(["gate.example.com"]);
  });

  // A URL that will not parse has no host to compare, so the guard cannot call it routed and
  // leaves it alone. The alternative, refusing anything unparseable, would break a page's own
  // requests for no privacy gain: an unparseable URL reaches no host either.
  it("lets a request through when its URL will not parse", async () => {
    const page = target();
    installLeakGuard(page, { routedHosts: ["gate.example.com"] });

    // Throws in the URL constructor even with a base, where a string like "::nonsense::" would
    // quietly resolve to a path on the base's own host and never reach this branch.
    await page.fetch("http://a b");

    expect(page.calls.length).toBe(1);
  });

  it("lets other hosts through, because only routed hosts are its business", async () => {
    const page = target();
    installLeakGuard(page, { routedHosts: ["gate.example.com"] });

    await page.fetch("https://docs.example.org/page");

    expect(page.calls).toEqual(["https://docs.example.org/page"]);
  });

  it("refuses an XMLHttpRequest to a routed host before it opens", () => {
    const page = target();
    installLeakGuard(page, { routedHosts: ["gate.example.com"] });
    const request = new page.XMLHttpRequest!() as unknown as FakeXhr;

    expect(() => request.open("POST", "https://gate.example.com/rpc")).toThrow(/through the tunnel/);
    expect(request.opened.length).toBe(0);
  });

  it("matches a host whatever case it is written in", async () => {
    const page = target();
    installLeakGuard(page, { routedHosts: ["Gate.Example.com"] });

    await expect(page.fetch("https://GATE.example.COM/rpc")).rejects.toThrow();
  });

  it("puts the page back as it found it", async () => {
    const page = target();
    const original = page.fetch;
    const guard = installLeakGuard(page, { routedHosts: ["gate.example.com"] });
    guard.release();

    expect(page.fetch).toBe(original);
    await page.fetch("https://gate.example.com/rpc");
    expect(page.calls.length).toBe(1);
  });

  // Stated rather than tested, because it cannot be tested from inside: the guard does not see
  // sendBeacon, EventSource, WebSocket, img or script sources, or cross-origin iframes. The page's
  // Content Security Policy is what stops those.
  it("does not claim to cover what it cannot see", () => {
    const page = target();
    const guard = installLeakGuard(page, { routedHosts: ["gate.example.com"] });

    expect([...guard.routedHosts]).toEqual(["gate.example.com"]);
    const beacon = vi.fn();
    // A beacon is not routed through fetch, so the guard never sees it.
    beacon("https://gate.example.com/rpc");
    expect(guard.blocked()).toEqual([]);
  });
});
