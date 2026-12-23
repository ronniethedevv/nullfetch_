import { describe, expect, it } from "vitest";
import { GateStartupError } from "../src/errors.ts";
import { parseRoutes } from "../src/routes.ts";

/** Whether a list sells a call at all, whatever the price. */
function servedBy(entries?: readonly string[]): (method: string, path: string) => boolean {
  const table = parseRoutes(entries);
  return (method, path) => table.unitsFor(method, path) !== undefined;
}

describe("the route list", () => {
  it("serves what it names and nothing else", () => {
    const serves = servedBy(["GET /v1/*", "POST /v1/search"]);

    expect(serves("GET", "/v1/users/42")).toBe(true);
    expect(serves("GET", "/v1/")).toBe(true);
    expect(serves("POST", "/v1/search")).toBe(true);

    expect(serves("DELETE", "/v1/users/42")).toBe(false);
    expect(serves("POST", "/v1/users")).toBe(false);
    expect(serves("GET", "/admin")).toBe(false);
    expect(serves("GET", "/v1")).toBe(false);
    expect(serves("GET", "/V1/users/42")).toBe(false);
    expect(serves("POST", "/v1/search/all")).toBe(false);
  });

  it("ignores the query, which is not part of a route", () => {
    const serves = servedBy(["GET /v1/search"]);

    expect(serves("GET", "/v1/search?q=bnb")).toBe(true);
    expect(serves("GET", "/v1/search?next=/../admin")).toBe(true);
    expect(serves("GET", "/admin?x=/v1/search")).toBe(false);
  });

  it("takes any method, or everything, when that is what it says", () => {
    expect(servedBy(["* /v1/*"])("DELETE", "/v1/users/42")).toBe(true);
    expect(servedBy(["* /*"])("PATCH", "/anything/at/all")).toBe(true);
    expect(servedBy(["get /v1/*"])("GET", "/v1/users")).toBe(true);
    expect(servedBy(undefined)("DELETE", "/admin")).toBe(true);
  });

  // Each of these is one plain segment to a URL parser, so it survives canonicalisation, and a
  // climb out of /v1 to a server that decodes before it routes.
  it("refuses a path that climbs once it is decoded, whatever the list allows", () => {
    for (const serves of [servedBy(["GET /v1/*"]), servedBy(["* /*"]), servedBy(undefined)]) {
      for (const path of [
        "/v1/..%2fadmin",
        "/v1/..%2Fadmin",
        "/v1/%2e%2e%2fadmin",
        "/v1/..%5cadmin",
        "/v1/..;/admin",
        "/v1/..%3b/admin",
        "/v1/x%2f..%2f..%2fadmin",
      ]) {
        expect(serves("GET", path), path).toBe(false);
      }
    }
  });

  // A router that matches with a `$` stops before a newline, so `/report%0A` runs the report.
  it("refuses a control character, however often it is encoded", () => {
    for (const serves of [servedBy(["GET /v1/*"]), servedBy(undefined)]) {
      for (const path of [
        "/v1/report%0A",
        "/v1/report%0d%0a",
        "/v1/report%00",
        "/v1/report%250a",
        "/v1/%7f",
        "/v1/%C2%85",
      ]) {
        expect(serves("GET", path), path).toBe(false);
      }
    }
  });

  it("leaves alone the dots and encoded slashes that do not climb", () => {
    const serves = servedBy(["GET /v1/*"]);

    for (const path of [
      "/v1/@scope%2fpackage",
      "/v1/a..b",
      "/v1/...",
      "/v1/file.tar.gz",
      "/v1/.well-known",
      "/v1/caf%C3%A9",
      "/v1/100%25",
    ]) {
      expect(serves("GET", path), path).toBe(true);
    }
  });

  it("refuses to start on an entry it cannot read or that could never match", () => {
    for (const entry of [
      "/v1/*",
      "GET v1",
      "GET",
      "*",
      "",
      "GET /v1/*/users",
      "GET /v1?x=1",
      "GET /a/../b",
      "GET /é",
    ]) {
      expect(() => parseRoutes([entry]), entry).toThrow(GateStartupError);
    }
    expect(() => parseRoutes([])).toThrow(/refuse every request/);
  });
});

describe("the price of a route", () => {
  const table = parseRoutes(["GET /v1/*", "POST /v1/search x5", "GET /v1/reports/* x3", "GET /v1/reports/full x20"]);

  it("is the listing's, unless the route says how many times that", () => {
    expect(table.unitsFor("GET", "/v1/users")).toBe(1n);
    expect(table.unitsFor("POST", "/v1/search?q=bnb")).toBe(5n);
    expect(parseRoutes(undefined).unitsFor("DELETE", "/anything")).toBe(1n);
  });

  it("comes from the most specific entry, whatever order they are written in", () => {
    const entries = ["GET /v1/*", "GET /v1/reports/* x3", "GET /v1/reports/full x20"];
    for (const list of [entries, entries.toReversed()]) {
      const routes = parseRoutes(list);
      expect(routes.unitsFor("GET", "/v1/users")).toBe(1n);
      expect(routes.unitsFor("GET", "/v1/reports/may")).toBe(3n);
      expect(routes.unitsFor("GET", "/v1/reports/full")).toBe(20n);
    }
    expect(parseRoutes(["* /v1/a x2", "GET /v1/a"]).unitsFor("GET", "/v1/a")).toBe(1n);
    expect(parseRoutes(["GET /v1/a", "* /v1/a x2"]).unitsFor("PUT", "/v1/a")).toBe(2n);
  });

  // Most servers treat some of these as the same address. The wildcard sells every one of them, so
  // priced by spelling, a slash on the end would turn a call that costs 20 into one that costs 1.
  it("cannot be lowered by spelling the route another way", () => {
    for (const path of [
      "/v1/reports/full/",
      "/v1/Reports/FULL",
      "/v1/reports/%66ull",
      "/v1/reports//full",
      "/v1//reports/full",
      "/v1/reports/full;a=1",
      "/v1/reports%2ffull",
      "/v1/reports/full%20",
      "/v1/reports/full%C2%A0/",
      "/v1/reports/%2566ull",
      "/v1/reports/%EF%BD%86ull",
      "/v1/reports/full.json",
      "/v1/reports/full.CSV",
      "/v1/reports/full%3Fa",
      "/v1/reports/full%23",
    ]) {
      expect(table.unitsFor("GET", path), path).toBe(20n);
    }
    expect(table.unitsFor("GET", "/v1/reports/fuller")).toBe(3n);
  });

  it("holds for a folder asked for without its last slash", () => {
    const folder = parseRoutes(["GET /v1/*", "GET /v1/search/* x5"]);
    for (const path of ["/v1/search", "/v1/Search", "/v1/search/", "/v1/search?q=1"]) {
      expect(folder.unitsFor("GET", path), path).toBe(5n);
    }
    expect(folder.unitsFor("GET", "/v1/searches")).toBe(1n);
  });

  // `/nf/info` shows the list, so a call may never cost more than the line that names it.
  it("is what the list says for a path it names, whatever another entry is close to", () => {
    const entries = ["GET /v1/Report x2", "GET /v1/report x20", "GET /v1/data", "GET /v1/data/* x9"];
    for (const list of [entries, entries.toReversed()]) {
      const routes = parseRoutes(list);
      expect(routes.unitsFor("GET", "/v1/Report")).toBe(2n);
      expect(routes.unitsFor("GET", "/v1/report")).toBe(20n);
      expect(routes.unitsFor("GET", "/v1/data")).toBe(1n);
    }
    // Neither line names this spelling, so it is the dearer of the two either way round.
    for (const list of [["GET /*", ...entries], ["GET /*", ...entries].toReversed()]) {
      expect(parseRoutes(list).unitsFor("GET", "/v1/REPORT")).toBe(20n);
    }
  });

  it("covers a HEAD that a server would answer by running the GET", () => {
    expect(parseRoutes(["* /v1/*", "GET /v1/report x20"]).unitsFor("HEAD", "/v1/report")).toBe(20n);
  });

  it("does not sell a route just because another spelling of it is on the list", () => {
    expect(parseRoutes(["GET /v1/report x20"]).unitsFor("GET", "/V1/report")).toBeUndefined();
    expect(parseRoutes(["GET /v1/report x20"]).unitsFor("HEAD", "/v1/report")).toBeUndefined();
  });

  it("refuses to start on a price that is not one, or that is two", () => {
    for (const entry of ["GET /v1/a x0", "GET /v1/a x", "GET /v1/a x-1", "GET /v1/a x1.5", "GET /v1/a 5"]) {
      expect(() => parseRoutes([entry]), entry).toThrow(GateStartupError);
    }
    expect(() => parseRoutes(["GET /v1/a", "get /v1/a x5"])).toThrow(/at two prices/);
    expect(() => parseRoutes(["GET /v1/a x5", "GET /v1/a x5"])).not.toThrow();
  });

  it("can be listed, as the seller wrote it", () => {
    expect(parseRoutes(["get /v1/*", "* /v1/search x5"]).routes).toEqual([
      { method: "GET", path: "/v1/*", units: 1n },
      { method: "*", path: "/v1/search", units: 5n },
    ]);
  });
});
