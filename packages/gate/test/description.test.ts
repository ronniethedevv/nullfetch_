import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDescription, readDescription } from "../src/description.ts";
import { parseRoutes } from "../src/routes.ts";

const ROUTES = parseRoutes(["GET /v1/*", "POST /v1/search x5"]);

const NOW = { description: "The weather in a city now.", request: "GET /v1/now?city=Lagos", answer: { celsius: 31 } };

async function file(contents: string): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), "nf-about-")), "about.json");
  await writeFile(path, contents, "utf8");
  return path;
}

describe("what a seller says about their API", () => {
  it("comes from a file, or from the setting itself on a host that takes no files", async () => {
    const json = JSON.stringify({
      description: " Weather for any city. ",
      limits: "60 calls a minute.",
      examples: [NOW],
    });
    const expected = {
      description: "Weather for any city.",
      limits: "60 calls a minute.",
      examples: [
        {
          description: "The weather in a city now.",
          method: "GET",
          path: "/v1/now?city=Lagos",
          units: 1n,
          answer: { celsius: 31 },
        },
      ],
    };

    expect(readDescription(await file(json), ROUTES)).toEqual(expected);
    expect(readDescription(json, ROUTES)).toEqual(expected);
  });

  it("takes what an example costs from the route list, and its path as a client will sign it", () => {
    const { examples } = checkDescription(
      {
        examples: [
          { description: "Search.", request: "post /v1/search", body: { name: "San" } },
          { description: "A city with a space in it.", request: "GET /v1/x/../now?city=São" },
        ],
      },
      ROUTES,
    );

    expect(examples).toMatchObject([
      { method: "POST", path: "/v1/search", units: 5n },
      { method: "GET", path: "/v1/now?city=S%C3%A3o", units: 1n },
    ]);
  });

  // Without the type a body goes as plain text, and an API that wants JSON answers as if there were none.
  it("says a JSON body is JSON, unless the seller has said what it is", () => {
    const sent = (example: object) =>
      checkDescription({ examples: [{ description: "Search.", request: "POST /v1/search", ...example }] }, ROUTES)
        .examples[0];

    expect(sent({ body: { name: "San" } })).toMatchObject({ headers: { "content-type": "application/json" } });
    expect(sent({ body: {}, headers: { "Content-Type": "application/ld+json" } })).toMatchObject({
      headers: { "content-type": "application/ld+json" },
    });
    expect(sent({ body: "name=San" })).not.toHaveProperty("headers");
  });

  it("is refused at the start when buyers would get it wrong, cut short or not at all", () => {
    const example = (over: object) => ({ examples: [NOW, { ...NOW, ...over }] });
    const faults: [unknown, RegExp][] = [
      [[], /must be an object/],
      [{ descripton: "x" }, /"descripton", which is not one of description, limits, examples/],
      [{ description: 5 }, /"description" must be text/],
      [{ description: "a".repeat(501) }, /"description" is 501 characters, and the most is 500/],
      [{ limits: " " }, /"limits" must be text/],
      [{ examples: {} }, /"examples" must be a list/],
      [{ examples: Array(51).fill(NOW) }, /51 examples, and the most is 50/],
      [example({ anser: 1 }), /example 2 has "anser"/],
      [example({ description: undefined }), /example 2: "description" must be text/],
      [example({ request: "/v1/now" }), /example 2: "request" must be a method and a path/],
      [example({ request: "DELETE /v1/now" }), /example 2: DELETE \/v1\/now is not on the route list/],
      [example({ request: "GET /v2/now" }), /example 2: GET \/v2\/now is not on the route list/],
      [example({ body: {} }), /example 2: a GET request cannot have a body/],
      [example({ headers: { "a b": "x" } }), /"a b" is not a header name/],
      [example({ headers: { accept: 1 } }), /the header "accept" must be text/],
      [example({ answer: "a".repeat(4_001) }), /"answer" is 4001 characters, and the most is 4000/],
    ];
    for (const [value, message] of faults) expect(() => checkDescription(value, ROUTES), `${message}`).toThrow(message);
  });

  // The page is public, and the seller's own key is the one they are most likely to have in a working example.
  it("never publishes a key", () => {
    for (const name of ["authorization", "X-Api-Key", "cookie"]) {
      const headers = { [name]: "sk-secret-value" };
      const attempt = () => checkDescription({ examples: [{ ...NOW, headers }] }, ROUTES);
      expect(attempt, name).toThrow(/looks like it holds a key/);
      expect(attempt, name).not.toThrow(/sk-secret-value/);
    }
  });

  // Someone can name the wrong file, and `.env` is beside this one.
  it("says where a file goes wrong and not what is in it", async () => {
    await expect(async () => readDescription(await file("SETTLER_PRIVATE_KEY=0x12"), ROUTES)).rejects.toThrow(
      /about\.json is not valid JSON: Unexpected token 'S'\.$/,
    );
    await expect(async () => readDescription(await file('{\n  "limits": "x",\n}'), ROUTES)).rejects.toThrow(
      /is not valid JSON: line 3 column 1\.$/,
    );
    // A comma after the last example, for which there is no line to give.
    await expect(async () => readDescription(await file('{ "examples": [{}, ] }'), ROUTES)).rejects.toThrow(
      /is not valid JSON: Unexpected token '\]'\.$/,
    );
    expect(() => readDescription("./absent.json", ROUTES)).toThrow(/could not be read: \.\/absent\.json/);
  });
});
