import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_PATHS, DEFAULT_ECHO_ORIGINS, NYM_API_ORIGIN, agentCsp, connectHosts } from "../src/agent/csp.ts";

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

  it("covers every path the console is served at", () => {
    expect(config.headers.map((entry) => entry.source).sort()).toEqual([...AGENT_PATHS].sort());
  });

  it("carries exactly the policy this module builds", () => {
    for (const entry of config.headers) {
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
