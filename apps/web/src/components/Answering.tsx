import type { SiteAnswer } from "@nullfetch/client";
import { useNow } from "../hooks/useNow.ts";
import { describeAnswer } from "../lib/providers.ts";

/** Whether a provider answered when it was last asked, how fast, and how long ago that was. */
export function Answering({ said }: { said: SiteAnswer | undefined }): React.ReactElement | null {
  const now = useNow();
  const answer = said === undefined ? undefined : describeAnswer(said, Number(now) * 1_000);
  if (answer === undefined) return null;
  return (
    <span className="answering">
      <i className={answer.live ? "sig" : "sig warn"} aria-hidden="true" />
      {answer.text}
    </span>
  );
}
