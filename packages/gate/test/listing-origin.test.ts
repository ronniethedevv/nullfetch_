import { describe, expect, it } from "vitest";
import { listingOriginError, listingOriginProblem } from "../src/listing-origin.ts";

describe("checking NF_PUBLIC_ORIGIN against the listing", () => {
  it("accepts an origin that matches the listing's endpoint", () => {
    expect(listingOriginProblem("https://seller.example.com/rpc", "https://seller.example.com")).toBeUndefined();
    expect(listingOriginProblem("https://seller.example.com", "https://seller.example.com")).toBeUndefined();
  });

  // The case this exists for. Both demo listings on chain 97 are registered at a loopback URL, so
  // a hosted seller that points NF_API_ID at one of them and NF_PUBLIC_ORIGIN at its real address
  // serves nothing, and says nothing about why.
  it("refuses a hosted origin against a listing registered on loopback", () => {
    const problem = listingOriginProblem("http://127.0.0.1:8787/rpc", "https://nullfetch-seller.fly.dev");

    expect(problem).toBeDefined();
    expect(problem?.expected).toBe("http://127.0.0.1:8787");
    expect(problem?.reason).toContain("http://127.0.0.1:8787/rpc");
    expect(problem?.reason).toContain("https://nullfetch-seller.fly.dev");
  });

  // A port is part of an origin, and a host that terminates TLS in front of the app is exactly
  // where someone writes the internal port by mistake.
  it("treats a differing port as a mismatch", () => {
    expect(listingOriginProblem("https://seller.example.com:8787/rpc", "https://seller.example.com")).toBeDefined();
    // The default port for the scheme is not part of the origin, so these two agree.
    expect(listingOriginProblem("https://seller.example.com:443/rpc", "https://seller.example.com")).toBeUndefined();
  });

  it("treats a differing scheme as a mismatch", () => {
    const problem = listingOriginProblem("http://seller.example.com/rpc", "https://seller.example.com");
    expect(problem?.expected).toBe("http://seller.example.com");
  });

  // A trailing slash is the other way this is written wrongly, and `URL.origin` never has one, so
  // a configured origin that does is a mismatch rather than something to quietly forgive.
  it("treats a trailing slash on the configured origin as a mismatch", () => {
    expect(listingOriginProblem("https://seller.example.com/rpc", "https://seller.example.com/")).toBeDefined();
  });

  it("reports an endpoint that is not a URL, with no origin to suggest", () => {
    const problem = listingOriginProblem("not a url", "https://seller.example.com");
    expect(problem?.expected).toBeUndefined();
    expect(problem?.reason).toContain("is not a URL");
  });

  it("reports an endpoint that is not http or https", () => {
    const problem = listingOriginProblem("ftp://seller.example.com/rpc", "https://seller.example.com");
    expect(problem?.expected).toBeUndefined();
    expect(problem?.reason).toContain("neither http nor https");
  });

  describe("the startup message", () => {
    it("names the API, both origins, and that the endpoint cannot be changed", () => {
      const problem = listingOriginProblem("http://127.0.0.1:8787/rpc", "https://nullfetch-seller.fly.dev");
      const message = listingOriginError(3n, problem!);

      expect(message).toContain("API 3");
      expect(message).toContain("http://127.0.0.1:8787");
      expect(message).toContain("https://nullfetch-seller.fly.dev");
      expect(message).toContain("401");
      expect(message).toContain("cannot be changed after registration");
    });

    it("asks for a usable listing when there is no origin to suggest", () => {
      const problem = listingOriginProblem("not a url", "https://seller.example.com");
      const message = listingOriginError(1n, problem!);

      expect(message).toContain("Register a listing whose endpoint is an http or https URL");
      expect(message).not.toContain("undefined");
    });
  });
});
