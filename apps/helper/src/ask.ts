import type { ReadStream } from "node:tty";
import { UsageError } from "./options.ts";

/**
 * Asks for the session string at the terminal without showing it.
 *
 * Typed at a prompt it stays out of the shell's history, where a value set on a command line ends up.
 */
export async function askHidden(
  question: string,
  input: Pick<ReadStream, "setRawMode" | "on" | "off" | "resume" | "pause">,
  output: { write(text: string): unknown },
): Promise<string> {
  output.write(question);
  input.setRawMode(true);
  input.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let typed = "";
      const onData = (chunk: Buffer | string): void => {
        for (const key of chunk.toString()) {
          if (key === "\r" || key === "\n") {
            input.off("data", onData);
            resolve(typed.trim());
            return;
          }
          if (key === "\u0003" || key === "\u0004") {
            input.off("data", onData);
            reject(new UsageError("Stopped."));
            return;
          }
          typed = key === "\u007f" || key === "\b" ? typed.slice(0, -1) : typed + key;
        }
      };
      input.on("data", onData);
    });
  } finally {
    input.setRawMode(false);
    input.pause();
    output.write("\n");
  }
}
