import { SITE_REPORT_PATH, readSiteReport } from "@nullfetch/client";
import type { SiteReport } from "@nullfetch/client";
import { useQuery } from "@tanstack/react-query";
import type { Deployment } from "../lib/deployment.ts";
import { checkProviders } from "../lib/providers.ts";
import type { Provider } from "../lib/providers.ts";
import type { ApiWithId } from "./useVaultReads.ts";

/** Longer than the server gives a site to answer. */
const TIMEOUT_MS = 20_000;

async function askServer(): Promise<SiteReport> {
  const answer = await fetch(SITE_REPORT_PATH, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!answer.ok) throw new Error(`the check answered ${answer.status}`);
  return readSiteReport(await answer.json());
}

/** Every listing, with whether the site it names says it is its own. */
export function useProviders(deployment: Deployment | undefined, apis: readonly ApiWithId[]): Provider[] {
  const report = useQuery({
    queryKey: ["site-report"],
    queryFn: askServer,
    enabled: deployment !== undefined,
    staleTime: 60_000,
    // One that failed is asked again. One that took this long would only take it twice.
    retry: (failed, error) => failed < 1 && error.name !== "TimeoutError",
  });
  if (deployment === undefined) return [];
  return checkProviders(apis, deployment, report.isPending ? "checking" : report.data);
}
