/** As much of an answer as goes back to an agent. More would fill its context and be cut there. */
const TEXT_BYTES = 100_000;
const IMAGE_BYTES = 2_000_000;

export type Part = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface ReadAnswer {
  part: Part;
  /** Whether it stopped before its end. */
  brokeOff: boolean;
  /** Every byte of it, unless it broke off or was not read to the end. */
  whole?: Uint8Array;
}

/**
 * An API's answer as something an agent can be shown.
 *
 * It may have been paid for by the time this runs, so nothing here throws: an answer that breaks off is
 * passed on as far as it got.
 */
export async function readAnswer(answer: Response): Promise<ReadAnswer> {
  const type = (answer.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const isImage = /^image\/(png|jpeg|gif|webp)$/.test(type);
  const isText = type === "" || /^text\/|json|xml|javascript|yaml|csv|x-www-form-urlencoded/.test(type);
  if (!isImage && !isText) {
    await answer.body?.cancel().catch(() => undefined);
    return { part: words(`(The answer is ${type}, which cannot be shown here. It was not kept.)`), brokeOff: false };
  }

  const limit = isImage ? IMAGE_BYTES : TEXT_BYTES;
  const { bytes, ending } = await readUpTo(answer, limit);
  const brokeOff = ending === "broken";
  if (isImage && ending === "whole") {
    const data = Buffer.from(bytes).toString("base64");
    return { part: { type: "image", data, mimeType: type }, brokeOff, whole: bytes };
  }
  if (isImage) return { part: words("(The answer is an image that is too large, or that broke off.)"), brokeOff };

  const text = new TextDecoder().decode(bytes);
  if (ending === "cut")
    return { part: words(`${text}\n(Cut here. Only the first ${limit} bytes are shown.)`), brokeOff };
  if (brokeOff) return { part: words(`${text}\n(The answer broke off here.)`), brokeOff };
  return { part: words(text === "" ? "(The answer is empty.)" : text), brokeOff, whole: bytes };
}

function words(text: string): Part {
  return { type: "text", text };
}

async function readUpTo(
  answer: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; ending: "whole" | "cut" | "broken" }> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (answer.body === null) return { bytes: new Uint8Array(), ending: "whole" };
  const reader = answer.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes: Buffer.concat(chunks), ending: "whole" };
      chunks.push(value);
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        return { bytes: Buffer.concat(chunks).subarray(0, limit), ending: "cut" };
      }
    }
  } catch {
    return { bytes: Buffer.concat(chunks), ending: "broken" };
  }
}
