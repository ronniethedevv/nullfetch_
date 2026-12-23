import { describe, expect, it } from "vitest";
import { NymError, isNymError } from "../src/errors.ts";
import { openRoute } from "../src/route.ts";

const SELLER = "https://gate.example.com";

function fetchThat(answer: (attempt: number) => Response): { fetch: typeof globalThis.fetch; urls: string[] } {
  const urls: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return answer(urls.length);
  }) as typeof globalThis.fetch;
  return { fetch, urls };
}

const lost = (): never => {
  throw new NymError("tunnel_not_ready", "The routed request to gate.example.com:443 timed out.");
};

describe("opening the way to a seller", () => {
  it("asks once when the seller answers", async () => {
    const { fetch, urls } = fetchThat(() => new Response("{}"));
    await openRoute(fetch, SELLER);
    expect(urls).toEqual([`${SELLER}/nf/whoami`]);
  });

  it("takes a refusal as an answer, because the way there is open", async () => {
    const { fetch, urls } = fetchThat(() => new Response("no", { status: 404 }));
    await openRoute(fetch, SELLER);
    expect(urls).toHaveLength(1);
  });

  it("asks again when an answer is lost", async () => {
    const { fetch, urls } = fetchThat((attempt) => (attempt < 3 ? lost() : new Response("{}")));
    await openRoute(fetch, SELLER);
    expect(urls).toHaveLength(3);
  });

  it("gives up after three and says nothing was charged", async () => {
    const { fetch, urls } = fetchThat(lost);
    const error = await openRoute(fetch, SELLER).catch((reason: unknown) => reason);
    expect(isNymError(error, "seller_not_reached")).toBe(true);
    expect((error as Error).message).toMatch(/nothing was charged/);
    expect(urls).toHaveLength(3);
  });

  // Three full time limits in a row is three minutes of waiting for an answer that is not coming.
  it("does not ask again once a request has used up its time", async () => {
    let clock = 0;
    const { fetch, urls } = fetchThat(() => {
      clock += 60_000;
      return lost();
    });
    const error = await openRoute(fetch, SELLER, () => clock).catch((reason: unknown) => reason);
    expect((error as Error).message).toMatch(/in 60 seconds.*nothing was charged/);
    expect(urls).toHaveLength(1);
  });

  it("does not repeat a request that was refused on purpose", async () => {
    const { fetch, urls } = fetchThat(() => {
      throw new NymError("not_routable", "Only HTTPS can be routed.");
    });
    const error = await openRoute(fetch, SELLER).catch((reason: unknown) => reason);
    expect(isNymError(error, "not_routable")).toBe(true);
    expect(urls).toHaveLength(1);
  });
});
