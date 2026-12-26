import type { ReactNode } from "react";
import { ATTACK_RUN } from "../lib/evidence.ts";

/** What came of attacking the live vault, in three numbers. */
export function AttackTally({ children }: { children?: ReactNode }): React.ReactElement {
  return (
    <div className="glass tally">
      <p>
        <strong className="num">{ATTACK_RUN.brokeARule}</strong>
        attacks that broke a rule
      </p>
      <div>
        <p>
          <strong className="num">{ATTACK_RUN.tried}</strong>
          attacks tried
        </p>
        <p>
          <strong className="num">{ATTACK_RUN.mined}</strong>
          mined as real transactions
        </p>
        {children}
      </div>
    </div>
  );
}
