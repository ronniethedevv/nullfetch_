/** As much of an answer as goes back to an agent. More would fill its context and be cut there. */
const TEXT_BYTES = 100_000;
const IMAGE_BYTES = 2_000_000;

export type Part = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/**
 * An API's answer as something an agent can be shown.
 *
 * It has been paid for by the time this runs, so nothing here throws: an answer that breaks off is
 * passed on as far as it got.
 */
export async function readAnswer(answer: Response): Promise<Part> {
  const type = (answer.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const isImage = /^image\/(png|jpeg|gif|webp)$/.test(type);
  const isText = type === "" || /^text\/|json|xml|javascript|yaml|csv|x-www-form-urlencoded/.test(type);
  if (!isImage && !isText) {
    await answer.body?.cancel().catch(() => undefined);
    return { type: "text", text: `(The answer is ${type}, which cannot be shown here. It was not kept.)` };
  }

  const limit = isImage ? IMAGE_BYTES : TEXT_BYTES;
  const { bytes, ending } = await readUpTo(answer, limit);
  if (isImage && ending === "whole") {
    return { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: type };
  }
  if (isImage) return { type: "text", text: `(The answer is an image that is too large, or that broke off.)` };

  const text = new TextDecoder().decode(bytes);
  if (ending === "cut") return { type: "text", text: `${text}\n(Cut here. Only the first ${limit} bytes are shown.)` };
  if (ending === "broken") return { type: "text", text: `${text}\n(The answer broke off here.)` };
  return { type: "text", text: text === "" ? "(The answer is empty.)" : text };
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
