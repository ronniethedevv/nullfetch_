import { readFileSync } from "node:fs";
import { MOST_EXAMPLES, MOST_SAMPLE, MOST_WORDS, isCredentialHeader } from "@nullfetch/client";
import { GateStartupError } from "./errors.ts";
import type { RouteTable } from "./routes.ts";

/** What the seller says about their API, for someone deciding whether to pay for it. All of it is public. */
export interface ApiDescription {
  description?: string;
  /** What the API holds a caller to, such as how many calls a minute. */
  limits?: string;
  examples: DescribedCall[];
}

/** One call as it would be made, and what it answers. */
export interface DescribedCall {
  description: string;
  method: string;
  path: string;
  /** What the route list charges for it, as a multiple of the listing's price. */
  units: bigint;
  headers?: Record<string, string>;
  body?: unknown;
  answer?: unknown;
}

/** Reads the seller's file, or the JSON itself where a host takes settings and no files. */
export function readDescription(setting: string, routes: RouteTable): ApiDescription {
  const isJson = setting.startsWith("{");
  const where = isJson ? "NF_DESCRIPTION" : setting;
  let raw = setting;
  if (!isJson) {
    try {
      raw = readFileSync(setting, "utf8");
    } catch {
      throw new GateStartupError(`NF_DESCRIPTION names a file that could not be read: ${setting}`);
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    // Where it goes wrong, or on which one character. The rest of the message quotes the file, and a setting that
    // names the wrong file could name a private one.
    const hint = /line \d+ column \d+|Unexpected token '.'/u.exec((error as Error).message)?.[0];
    throw new GateStartupError(`${where} is not valid JSON${hint === undefined ? "" : `: ${hint}`}.`);
  }
  return checkDescription(value, routes, where);
}

/**
 * Refuses anything that would reach buyers cut short, or not at all.
 *
 * An example is a promise that the call works. So each one has to be on the route list, and what it costs is taken
 * from there and never from the seller's text.
 */
export function checkDescription(value: unknown, routes: RouteTable, where = "The description"): ApiDescription {
  const { description, limits, examples = [] } = fields(value, ["description", "limits", "examples"], where);
  if (!Array.isArray(examples)) throw new GateStartupError(`${where}: "examples" must be a list.`);
  if (examples.length > MOST_EXAMPLES) {
    throw new GateStartupError(`${where} has ${examples.length} examples, and the most is ${MOST_EXAMPLES}.`);
  }
  return {
    ...(description === undefined ? {} : { description: words(description, `${where}: "description"`) }),
    ...(limits === undefined ? {} : { limits: words(limits, `${where}: "limits"`) }),
    examples: examples.map((example, index) => checkExample(example, routes, `${where}, example ${index + 1}`)),
  };
}

function checkExample(value: unknown, routes: RouteTable, where: string): DescribedCall {
  const example = fields(value, ["description", "request", "headers", "body", "answer"], where);
  const { body, answer } = example;

  const [, name, target] = /^([A-Za-z]{1,10})\s+(\/\S*)$/.exec(words(example.request, `${where}: "request"`)) ?? [];
  if (name === undefined || target === undefined) {
    throw new GateStartupError(`${where}: "request" must be a method and a path, such as "GET /v1/now?city=Lagos".`);
  }
  // Spelled the way a client will sign it.
  const { pathname, search } = new URL(`http://gate.invalid${target}`);
  const [method, path] = [name.toUpperCase(), `${pathname}${search}`];
  const units = routes.unitsFor(method, path);
  if (units === undefined) {
    throw new GateStartupError(`${where}: ${method} ${path} is not on the route list, so nobody could call it.`);
  }

  if (body !== undefined && (method === "GET" || method === "HEAD")) {
    throw new GateStartupError(`${where}: a ${method} request cannot have a body.`);
  }
  const headers = checkHeaders(example.headers, where);
  // Left out, the call would go as plain text, and many APIs then ignore the body.
  if (typeof body === "object" && body !== null) headers["content-type"] ??= "application/json";

  return {
    description: words(example.description, `${where}: "description"`),
    method,
    path,
    units,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    ...(body === undefined ? {} : { body: sample(body, `${where}: "body"`) }),
    ...(answer === undefined ? {} : { answer: sample(answer, `${where}: "answer"`) }),
  };
}

function checkHeaders(value: unknown, where: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (value === undefined) return headers;
  if (!isObject(value)) throw new GateStartupError(`${where}: "headers" must be an object of names and text values.`);
  for (const [name, text] of Object.entries(value)) {
    if (!/^[\w-]{1,60}$/.test(name)) throw new GateStartupError(`${where}: "${name}" is not a header name.`);
    if (isCredentialHeader(name)) {
      throw new GateStartupError(
        `${where}: "${name}" looks like it holds a key. Everyone can read this, and buyers never send one.`,
      );
    }
    headers[name.toLowerCase()] = words(text, `${where}: the header "${name}"`);
  }
  return headers;
}

/** A misspelled name is refused, because what it holds would silently be missing. */
function fields(value: unknown, names: readonly string[], where: string): Record<string, unknown> {
  if (!isObject(value)) throw new GateStartupError(`${where} must be an object with ${names.join(", ")}.`);
  const other = Object.keys(value).find((name) => !names.includes(name));
  if (other !== undefined) {
    throw new GateStartupError(`${where} has "${other}", which is not one of ${names.join(", ")}.`);
  }
  return value;
}

function words(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new GateStartupError(`${what} must be text.`);
  const text = value.trim();
  if (text.length <= MOST_WORDS) return text;
  throw new GateStartupError(`${what} is ${text.length} characters, and the most is ${MOST_WORDS}.`);
}

function sample(value: unknown, what: string): unknown {
  const { length } = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (length <= MOST_SAMPLE) return value;
  throw new GateStartupError(`${what} is ${length} characters, and the most is ${MOST_SAMPLE}. Shorten it.`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
