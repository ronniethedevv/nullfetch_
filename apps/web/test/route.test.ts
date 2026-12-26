import { describe, expect, it } from "vitest";
import { appLinks, sectionLinks } from "../src/lib/nav.ts";
import { ROUTES, pageTitle, routeFromHash, sectionOf } from "../src/lib/route.ts";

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

  it("stays in the section when only the page is not one it knows", () => {
    expect(routeFromHash("#/buyer/nonsense")).toBe("buyer");
    expect(routeFromHash("#/privacy/limits/more")).toBe("privacy");
    expect(routeFromHash("#/buyer/money")).toBe("buyer/money");
  });

  it("ignores a query it has no use for", () => {
    expect(routeFromHash("#/buyer?other=3")).toBe("buyer");
    expect(routeFromHash("#/how?api=3")).toBe("how");
  });

  // Agents and sellers have these links already, so the pages they lead to can move and the links cannot.
  it("opens a link about one listing or one agent on the page that is about it", () => {
    expect(routeFromHash("#/providers?api=3")).toBe("providers/one");
    expect(routeFromHash("#/buyer?api=3")).toBe("buyer/approve");
    expect(routeFromHash("#/buyer?app=0x1")).toBe("buyer/approve");
    expect(routeFromHash("#/buyer/approve?api=3")).toBe("buyer/approve");
  });

  it("reads a route in capitals, or with a slash or an anchor after it", () => {
    expect(routeFromHash("#/BUYER")).toBe("buyer");
    expect(routeFromHash("#/how#top")).toBe("how");
    expect(routeFromHash("#/providers/")).toBe("providers");
    expect(routeFromHash("#/buyer/?api=2")).toBe("buyer/approve");
    expect(routeFromHash("#/Seller/Add/")).toBe("seller/add");
  });

  it("reads a route written without the slash", () => {
    expect(routeFromHash("#buyer")).toBe("buyer");
  });
});

describe("the title in the browser's tab", () => {
  it("names the page, and which provider a page is about", () => {
    expect(["", "#call", "#/buyer", "#/buyer/money", "#/providers"].map(pageTitle)).toEqual([
      "NullFetch",
      "NullFetch",
      "Your balance and apps - NullFetch",
      "Add or withdraw money - NullFetch",
      "Providers - NullFetch",
    ]);
    expect(pageTitle("#/providers?api=12")).toBe("Provider #12 - NullFetch");
    expect(pageTitle("#/providers?api=x")).toBe("Provider - NullFetch");
    expect(new Set(ROUTES.map((route) => pageTitle(`#/${route}`))).size).toBe(ROUTES.length);
  });
});

describe("the links between the pages", () => {
  it("leads to every page but home and a single provider's, which has no address of its own", () => {
    const links = ROUTES.flatMap((route) => [...appLinks(route), ...sectionLinks(route)]).map(({ href }) => href);
    for (const route of ROUTES) {
      if (route !== "home" && route !== "providers/one") expect(links).toContain(`#/${route}`);
    }
    for (const href of new Set(links)) {
      if (href.startsWith("#/")) expect(href).toBe(`#/${routeFromHash(href)}`);
    }
  });

  it("marks one section, and one page where the section lists them", () => {
    for (const route of ROUTES) {
      if (route === "home") continue;
      const marked = appLinks(route).filter(({ current }) => current === true);
      expect(marked.map(({ href }) => href)).toEqual([`#/${sectionOf(route)}`]);
      const pages = sectionLinks(route);
      if (pages.length > 0)
        expect(pages.filter(({ current }) => current).map(({ href }) => href)).toEqual([`#/${route}`]);
    }
  });
});
