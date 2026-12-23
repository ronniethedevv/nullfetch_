import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { agentFromHash } from "../lib/approve-link.ts";

/** The agent the page was opened for, until the buyer has answered it. */
export function useAgentRequest(): { agent: Address | "damaged" | undefined; answered: () => void } {
  const [agent, setAgent] = useState(() => agentFromHash(window.location.hash));

  useEffect(() => {
    const read = (): void => setAgent(agentFromHash(window.location.hash));
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const answered = useCallback(() => {
    // Out of the address bar as well, so a reload does not ask again.
    window.history.replaceState(null, "", "#/buyer");
    setAgent(undefined);
  }, []);

  return { agent, answered };
}
