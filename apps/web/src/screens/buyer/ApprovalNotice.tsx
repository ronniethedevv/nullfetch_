import { useSyncExternalStore } from "react";
import type { Address } from "viem";
import { approvalStore } from "../../lib/approval.ts";

/** Points back to an approval someone walked away from. The key at the end of it is shown once and kept nowhere. */
export function ApprovalNotice({ account }: { account: Address }): React.ReactElement | null {
  const approval = useSyncExternalStore(approvalStore.subscribe, () => approvalStore.get(account));
  if (approval === undefined) return null;
  if (approval.step === "open") {
    return (
      <p className="notice ok">
        Your app is approved.{" "}
        <a href="#/buyer/approve">{approval.session === "" ? "See what comes next" : "Copy its key, shown once"}</a>
      </p>
    );
  }
  return approval.step === "failed" ? (
    <p className="notice err">
      That approval did not go through. <a href="#/buyer/approve">See why</a>
    </p>
  ) : (
    <p className="notice warn">
      An app is being approved. Leave this tab open. <a href="#/buyer/approve">See how far it is</a>
    </p>
  );
}
