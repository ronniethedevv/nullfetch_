import { useEffect, useState } from "react";
import { apiFromHash } from "../lib/approve-link.ts";

/** The listing the address bar points at, if any. */
export function useLinkedApi(): bigint | undefined {
  const [api, setApi] = useState(() => apiFromHash(window.location.hash));

  useEffect(() => {
    const read = (): void => setApi(apiFromHash(window.location.hash));
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  return api;
}
