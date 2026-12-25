import { describe, expect, it } from "vitest";
import { ROUTES, routeFromHash } from "../src/lib/route.ts";

describe("hash routing", () => {
  it("reads every route this app has", () => {
    for (const route of ROUTES) {
      expect(routeFromHash(`#/${route}`)).toBe(route);
    }
  });

  it("falls back to home for anything else", () => {
    for (const hash of ["", "#", "#/", "#/nonsense", "#buyerx"]) {
      expect(routeFromHash(hash), hash).toBe("home");
    }
  });

  it("ignores a query after the route", () => {
    expect(routeFromHash("#/buyer?app=3")).toBe("buyer");
  });

  it("reads a route in capitals, or with a slash or an anchor after it", () => {
    expect(routeFromHash("#/BUYER")).toBe("buyer");
    expect(routeFromHash("#/how#top")).toBe("how");
    expect(routeFromHash("#/providers/")).toBe("providers");
    expect(routeFromHash("#/buyer/?api=2")).toBe("buyer");
  });

  it("reads a route written without the slash", () => {
    expect(routeFromHash("#buyer")).toBe("buyer");
  });
});
