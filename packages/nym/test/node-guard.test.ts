import { createServer } from "node:http";
import { connect } from "node:net";
import type { AddressInfo, Server } from "node:net";
import { connect as connectTls } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { isNymError } from "../src/errors.ts";
import { refuseDirectConnections } from "../src/node-guard.ts";
import type { DirectGuard } from "../src/node-guard.ts";

let guard: DirectGuard | undefined;
const servers: Server[] = [];

afterEach(() => {
  guard?.remove();
  guard = undefined;
  for (const server of servers.splice(0)) server.close();
});

const failure = (socket: { once(event: "error", listener: (error: Error) => void): unknown }): Promise<Error> =>
  new Promise((resolve) => socket.once("error", resolve));

describe("refusing direct connections", () => {
  it("stops a direct fetch, by name or by address", async () => {
    guard = refuseDirectConnections();

    for (const url of ["https://seller.example.com/v1", "https://192.0.2.7/v1", "http://[2001:db8::1]/"]) {
      const error = (await fetch(url).catch((reason: unknown) => reason)) as Error;
      expect(isNymError(error.cause, "bypass_detected"), url).toBe(true);
    }

    expect(guard.refused()).toEqual(["seller.example.com", "192.0.2.7", "2001:db8::1"]);
  });

  // Looking a seller's name up is already telling someone who is asked.
  it("stops it before the name is looked up", async () => {
    guard = refuseDirectConnections();
    let looked = 0;
    const lookup = (() => (looked += 1)) as never;

    expect(isNymError(await failure(connect({ host: "seller.example.com", port: 443, lookup })))).toBe(true);
    expect(isNymError(await failure(connectTls({ host: "seller.example.com", port: 443, lookup })))).toBe(true);
    expect(isNymError(await failure(connect(443, "seller.example.com")))).toBe(true);

    expect(looked).toBe(0);
  });

  it("is not taken in by a name that starts like this machine's address", async () => {
    guard = refuseDirectConnections();
    await failure(connect(443, "127.0.0.1.example.com"));
    await failure(connect(443, "localhost.example.com"));
    expect(guard.refused()).toHaveLength(2);
  });

  it("lets connections to this machine through, and everything once it is removed", async () => {
    guard = refuseDirectConnections();
    const server = createServer((_request, response) => void response.end("here"));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe("here");
    expect(await (await fetch(`http://localhost:${port}`)).text()).toBe("here");
    expect(guard.refused()).toEqual([]);

    guard.remove();
    // Not refused by us any more. Nothing has that name, so nothing leaves for it.
    const error = await failure(connect(443, "seller.invalid"));
    expect(isNymError(error)).toBe(false);
  });
});
