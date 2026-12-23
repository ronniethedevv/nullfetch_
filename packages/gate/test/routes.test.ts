import { describe, expect, it } from "vitest";
import { GateStartupError } from "../src/errors.ts";
import { parseRoutes } from "../src/routes.ts";

describe("the route list", () => {
  it("serves what it names and nothing else", () => {
    const serves = parseRoutes(["GET /v1/*", "POST /v1/search"]);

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
    const serves = parseRoutes(["GET /v1/search"]);

    expect(serves("GET", "/v1/search?q=bnb")).toBe(true);
    expect(serves("GET", "/v1/search?next=/../admin")).toBe(true);
    expect(serves("GET", "/admin?x=/v1/search")).toBe(false);
  });

  it("takes any method, or everything, when that is what it says", () => {
    expect(parseRoutes(["* /v1/*"])("DELETE", "/v1/users/42")).toBe(true);
    expect(parseRoutes(["* /*"])("PATCH", "/anything/at/all")).toBe(true);
    expect(parseRoutes(["get /v1/*"])("GET", "/v1/users")).toBe(true);
    expect(parseRoutes(undefined)("DELETE", "/admin")).toBe(true);
  });

  // Each of these is one plain segment to a URL parser, so it survives canonicalisation, and a
  // climb out of /v1 to a server that decodes before it routes.
  it("refuses a path that climbs once it is decoded, whatever the list allows", () => {
    for (const serves of [parseRoutes(["GET /v1/*"]), parseRoutes(["* /*"]), parseRoutes(undefined)]) {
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

  it("leaves alone the dots and encoded slashes that do not climb", () => {
    const serves = parseRoutes(["GET /v1/*"]);

    for (const path of ["/v1/@scope%2fpackage", "/v1/a..b", "/v1/...", "/v1/file.tar.gz", "/v1/.well-known"]) {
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
