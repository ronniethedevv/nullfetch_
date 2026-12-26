import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { agentFromHash } from "../lib/approve-link.ts";

/**
 * The agent the page was opened for, until the buyer has answered it.
 *
 * Looking at another of the buyer's pages is no answer: with an empty balance the first thing to do is to add money.
 * Any other link is one. Whatever a second link fills in must not end up in a form that a first one opened.
 */
export function useAgentRequest(): { agent: Address | "damaged" | undefined; answered: () => void } {
  const [agent, setAgent] = useState(() => agentFromHash(window.location.hash));

  useEffect(() => {
    const read = (): void => {
      const { hash } = window.location;
      if (hash.includes("?")) setAgent(agentFromHash(hash));
    };
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const answered = useCallback(() => {
    setAgent(undefined);
    // In place of the link, so that neither a reload nor the Back button asks again.
    window.location.replace("#/buyer");
  }, []);

  return { agent, answered };
}
