import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_PATHS, DEFAULT_ECHO_ORIGINS, NYM_API_ORIGIN, agentCsp, connectHosts } from "../src/agent/csp.ts";
import { DEFAULT_RPC_URL, SDK_HOSTS, dashboardCsp } from "../src/config/csp.ts";

describe("the agent console's content security policy", () => {
  it("names every directive that does not fall back to connect-src", () => {
    const policy = agentCsp();
    for (const directive of ["default-src", "script-src", "img-src", "form-action", "frame-src", "object-src"]) {
      expect(policy).toContain(`${directive} `);
    }
    expect(policy).toContain("default-src 'none'");
    // An <img src> to a routed host would leave the page, and img-src is not covered by connect-src.
    expect(policy).toContain("img-src 'self' data:");
  });

  it("allows the mixnet's worker, or setup fails with an error that never mentions CSP", () => {
    expect(agentCsp()).toContain("worker-src 'self' blob:");
  });

  it("allows wasm but not eval", () => {
    const policy = agentCsp();
    expect(policy).toContain("'wasm-unsafe-eval'");
    expect(policy).not.toContain("'unsafe-eval'");
  });

  it("opens wss broadly, because gateway hostnames come from the runtime topology", () => {
    const hosts = connectHosts(agentCsp());
    expect(hosts).toContain("wss:");
    expect(hosts).toContain(NYM_API_ORIGIN);
  });

  // Named for what it checks. It used to be called "nothing on the page can reach the seller
  // directly", which `wss:` on the line above makes false: a scheme source matches every host, so a
  // WebSocket to the seller is not refused by this policy. The honest claim is about the hosts.
  it("names no host beyond self, the nym-api and the echo services", () => {
    const hosts = connectHosts(agentCsp({ echoServices: [] }));
    expect(hosts).toEqual(["'self'", "wss:", NYM_API_ORIGIN]);
  });

  it("allows the echo services, which are the one direct leg", () => {
    const hosts = connectHosts(agentCsp());
    for (const origin of DEFAULT_ECHO_ORIGINS) expect(hosts).toContain(origin);
  });

  it("keeps the dev server's relaxations out of production", () => {
    const production = agentCsp();
    // style-src carries 'unsafe-inline' in production too, so the check is on script-src alone.
    expect(production).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(production).not.toContain("ws:");
    expect(production).not.toContain("localhost");

    const dev = agentCsp({ dev: true });
    expect(dev).toContain("script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'");
    expect(connectHosts(dev)).toContain("ws:");
  });

  it("frames nothing and is framed by nothing", () => {
    const policy = agentCsp();
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("base-uri 'none'");
  });
});

describe("the policy the host actually serves", () => {
  // The header is the only place the policy can live: a server-set default-src overrides a meta
  // tag. That means the string is duplicated in vercel.json, so this test is what keeps the copy
  // that ships equal to the copy the dev server and the tests exercise.
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as {
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };

  // The console's own paths, plus the catch-all that covers the dashboard. Vercel applies the
  // most specific match, so the console's entries still win on their own paths.
  const consoleEntries = config.headers.filter((entry) => AGENT_PATHS.includes(entry.source));

  it("covers every path the console is served at, and everything else as well", () => {
    expect(consoleEntries.map((entry) => entry.source).sort()).toEqual([...AGENT_PATHS].sort());
    expect(config.headers.map((entry) => entry.source)).toContain("/(.*)");
  });

  it("carries exactly the policy this module builds", () => {
    for (const entry of consoleEntries) {
      const header = entry.headers.find((item) => item.key === "content-security-policy");
      expect(header?.value).toBe(agentCsp());
    }
  });

  it("sends no referrer, so the seller's origin is not leaked to the echo services", () => {
    for (const entry of config.headers) {
      expect(entry.headers.find((item) => item.key === "referrer-policy")?.value).toBe("no-referrer");
    }
  });
});

describe("the dashboard's content security policy", () => {
  const policy = dashboardCsp({ rpcUrl: DEFAULT_RPC_URL });

  // The dashboard went without a policy while the agent console had one, which was the wrong way
  // round: the console holds no wallet, no SDK and no credentials, and this page holds all three.
  // The SDK keeps its transport key pair and the signed permit in same-origin IndexedDB.
  it("names every directive that does not fall back to connect-src", () => {
    for (const directive of ["default-src", "script-src", "img-src", "form-action", "frame-src", "object-src"]) {
      expect(policy).toContain(`${directive} `);
    }
    expect(policy).toContain("default-src 'none'");
  });

  // Without this the wallet-connected dashboard, which carries "Withdraw everything" and "Revoke",
  // can be put in a frame.
  it("refuses to be framed", () => {
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it("allows wasm but not eval, because the encryption runs as WebAssembly", () => {
    expect(policy).toContain("'wasm-unsafe-eval'");
    expect(policy).not.toContain("'unsafe-eval'");
  });

  it("reaches the RPC endpoint and every host the SDK names, and nothing else", () => {
    const connect = /connect-src ([^;]+)/.exec(policy)?.[1]?.split(" ") ?? [];
    expect(connect).toContain("'self'");
    expect(connect).toContain(new URL(DEFAULT_RPC_URL).origin);
    for (const host of SDK_HOSTS) expect(connect).toContain(host);
    expect(connect.length).toBe(2 + SDK_HOSTS.length);
  });

  // Unlike the console, this page opens no websocket, so it does not need the scheme-wide `wss:`
  // source that matches every host.
  it("does not open connect-src to every host over wss", () => {
    expect(policy).not.toContain("wss:");
  });

  it("follows whichever endpoint the app was pointed at", () => {
    expect(dashboardCsp({ rpcUrl: "https://rpc.example.com/path" })).toContain("https://rpc.example.com");
  });

  it("keeps the dev relaxations out of the shipped policy", () => {
    expect(policy).not.toContain("'unsafe-inline' ");
    expect(policy).not.toContain("localhost");
    expect(dashboardCsp({ rpcUrl: DEFAULT_RPC_URL, dev: true })).toContain("localhost");
  });

  it("is the policy vercel.json actually serves on every path but the console's", () => {
    const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[];
    };
    const entry = config.headers.find((h) => h.source === "/(.*)");
    expect(entry).toBeDefined();
    const served = entry?.headers.find((h) => h.key === "content-security-policy")?.value;
    expect(served).toBe(policy);
    expect(entry?.headers.map((h) => h.key)).toContain("x-content-type-options");
    expect(entry?.headers.map((h) => h.key)).toContain("referrer-policy");
  });
});
