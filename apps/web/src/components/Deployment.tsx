import { CHAIN } from "../config/wagmi.ts";
import { readDeployment } from "../lib/deployment.ts";
import type { Deployment } from "../lib/deployment.ts";

/**
 * Tells the user when there is nothing deployed yet, rather than showing empty cards.
 *
 * Before the vault is deployed `deployments.json` carries `"vault": null`, and every screen that
 * reads the chain would otherwise render blanks with no explanation.
 */
export function useDeployment(): Deployment | undefined {
  const state = readDeployment(CHAIN.id);
  return state.status === "ready" ? state.deployment : undefined;
}

export function DeploymentNotice() {
  const state = readDeployment(CHAIN.id);
  if (state.status === "ready") return null;

  return (
    <div className="notice err">
      <p>
        {state.status === "not_deployed"
          ? `The vault is not deployed on ${CHAIN.name} yet, so there is nothing to read. The addresses come from deployments.json.`
          : `This build has no addresses for chain ${state.chainId}.`}
      </p>
    </div>
  );
}
