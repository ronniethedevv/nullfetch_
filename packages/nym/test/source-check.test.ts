import { describe, expect, it, vi } from "vitest";
import {
  ECHO_SERVICES,
  checkSourceAddress,
  classifyNymSource,
  readEchoAddress,
  truncate,
} from "../src/source-check.ts";

function text(value: string, status = 200): Response {
  return new Response(value, { status, headers: { "content-type": "text/plain" } });
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

const EXIT_SET = [{ ip_addresses: ["198.51.100.7"] }, { ip_addresses: ["203.0.113.8"] }];

describe("the source address check", () => {
  it("compares the two legs and looks the routed address up", async () => {
    const check = await checkSourceAddress({
      routedFetch: (async () => text("198.51.100.7")) as typeof globalThis.fetch,
      directFetch: (async (input: string | URL | Request) =>
        String(input).includes("nym-nodes") ? json(EXIT_SET) : text("203.0.113.9")) as typeof globalThis.fetch,
    });

    expect(check.routedSourceDiffersFromDirect).toBe(true);
    expect(check.routedSourceRole).toBe("active-exit-gateway");
    expect(check.service).toBe(ECHO_SERVICES[0]);
  });

  it("keeps only truncated addresses, because the report is uploaded", async () => {
    const check = await checkSourceAddress({
      routedFetch: (async () => text("198.51.100.7")) as typeof globalThis.fetch,
      directFetch: (async (input: string | URL | Request) =>
        String(input).includes("nym-nodes") ? json(EXIT_SET) : text("203.0.113.9")) as typeof globalThis.fetch,
    });

    expect(check.directSource).toBe("203.0.0.0/16");
    expect(check.routedSource).toBe("198.51.0.0/16");
    expect(JSON.stringify(check)).not.toContain("203.0.113.9");
  });

  it("reports no difference when both legs left from the same address", async () => {
    const check = await checkSourceAddress({
      routedFetch: (async () => text("203.0.113.9")) as typeof globalThis.fetch,
      directFetch: (async (input: string | URL | Request) =>
        String(input).includes("nym-nodes") ? json(EXIT_SET) : text("203.0.113.9")) as typeof globalThis.fetch,
    });

    expect(check.routedSourceDiffersFromDirect).toBe(false);
  });

  // The endpoint is marked unstable by Nym, so a failure there is `unknown`. Reporting `false`
  // because a URL moved would turn a working tunnel into a failed check.
  it("answers unknown when the exit set cannot be read", async () => {
    for (const exitSet of [json({}, 503), json({}), new Response("not json")]) {
      const check = await checkSourceAddress({
        routedFetch: (async () => text("198.51.100.7")) as typeof globalThis.fetch,
        directFetch: (async (input: string | URL | Request) =>
          String(input).includes("nym-nodes") ? exitSet : text("203.0.113.9")) as typeof globalThis.fetch,
      });

      expect(check.routedSourceRole).toBe("unknown");
      expect(check.routedSourceDiffersFromDirect).toBe(true);
    }
  });

  // The payload's shape is unstable too, so addresses are gathered from anywhere in it: a
  // hard-coded path that moved would return an empty set, which reads as "not a Nym exit".
  it("finds addresses wherever the payload keeps them", async () => {
    const check = await checkSourceAddress({
      routedFetch: (async () => text("198.51.100.7")) as typeof globalThis.fetch,
      directFetch: (async (input: string | URL | Request) =>
        String(input).includes("nym-nodes")
          ? json({ nodes: [{ description: { host_information: { ip_address: ["198.51.100.7"] } } }] })
          : text("203.0.113.9")) as typeof globalThis.fetch,
    });

    expect(check.routedSourceRole).toBe("active-exit-gateway");
  });

  it("moves to the next echo service when one does not answer on both paths", async () => {
    const routed = vi.fn(async (input: string | URL | Request) =>
      String(input) === ECHO_SERVICES[0] ? text("", 500) : text("198.51.100.7"),
    );
    const check = await checkSourceAddress({
      routedFetch: routed as unknown as typeof globalThis.fetch,
      directFetch: (async (input: string | URL | Request) =>
        String(input).includes("nym-nodes") ? json(EXIT_SET) : text("203.0.113.9")) as typeof globalThis.fetch,
    });

    expect(check.service).toBe(ECHO_SERVICES[1]);
  });

  it("says so when no service answered, rather than claim a pass", async () => {
    const check = await checkSourceAddress({
      routedFetch: (async () => {
        throw new Error("the tunnel is not up");
      }) as typeof globalThis.fetch,
      directFetch: (async () => text("203.0.113.9")) as typeof globalThis.fetch,
    });

    expect(check.routedSourceDiffersFromDirect).toBe(false);
    expect(check.routedSourceRole).toBe("unknown");
    expect(check.note).toMatch(/could not be compared/);
  });
});

describe("truncation", () => {
  it("keeps two octets of IPv4 and two groups of IPv6", () => {
    expect(truncate("198.51.100.7")).toBe("198.51.0.0/16");
    expect(truncate("2001:db8:1234::1")).toBe("2001:db8::/32");
    expect(truncate(undefined)).toBe(undefined);
    expect(truncate("nonsense")).toBe(undefined);
  });
});

describe("the pieces the browser console reuses", () => {
  it("reads one echo service and bounds what it will accept", async () => {
    const page = "<!doctype html><title>not an address</title>".repeat(4);
    expect(await readEchoAddress((async () => text("203.0.113.9")) as typeof globalThis.fetch, "https://echo")).toBe(
      "203.0.113.9",
    );
    expect(await readEchoAddress((async () => text(page)) as typeof globalThis.fetch, "https://echo")).toBeUndefined();
    expect(
      await readEchoAddress((async () => text("", 500)) as typeof globalThis.fetch, "https://echo"),
    ).toBeUndefined();
  });

  // The two lists are different claims, so each is served from its own URL here and the test
  // names which one answered.
  const NODE_SET = { nodes: { data: [{ ip_addresses: ["198.51.100.7"] }, { ip_addresses: ["203.0.113.50"] }] } };
  const twoLists = (async (input: string | URL | Request) =>
    String(input).includes("exit-gateways") ? json(EXIT_SET) : json(NODE_SET)) as typeof globalThis.fetch;

  it("calls an address in the active exit set exactly that", async () => {
    expect(await classifyNymSource(twoLists, "198.51.100.7")).toBe("active-exit-gateway");
  });

  it("calls a published node that is not an active exit gateway a published node", async () => {
    // The case that made this a three-way answer: a real run left from such an address and the
    // old boolean called it "not a Nym address".
    expect(await classifyNymSource(twoLists, "203.0.113.50")).toBe("published-node");
  });

  // A browser otherwise waits minutes on a connection that is not answering, once per service.
  it("gives up on an echo service that does not answer", async () => {
    const hangs = ((_input: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof globalThis.fetch;
    expect(await readEchoAddress(hangs, "https://echo", 20)).toBeUndefined();
  });

  it("fails an address only when both lists were read and neither holds it", async () => {
    expect(await classifyNymSource(twoLists, "192.0.2.1")).toBe("not-published");
  });

  it("answers unknown when a list could not be read, never not-published", async () => {
    const down = (async () => json({}, 503)) as typeof globalThis.fetch;
    expect(await classifyNymSource(down, "198.51.100.7")).toBe("unknown");

    // The exit set answers and does not hold it, but the node set is down: that is not enough to
    // say the address is published nowhere.
    const halfDown = (async (input: string | URL | Request) =>
      String(input).includes("exit-gateways") ? json(EXIT_SET) : json({}, 503)) as typeof globalThis.fetch;
    expect(await classifyNymSource(halfDown, "192.0.2.1")).toBe("unknown");
  });

  it("does not read the node set when the exit set already answered", async () => {
    const urls: string[] = [];
    const counting = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return json(EXIT_SET);
    }) as typeof globalThis.fetch;
    await classifyNymSource(counting, "198.51.100.7");
    expect(urls).toHaveLength(1);
  });
});
