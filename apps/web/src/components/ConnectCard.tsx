import type { ReactNode } from "react";
import { ConnectButton } from "./Wallet.tsx";

/** What a screen that needs a wallet shows until there is one. */
export function ConnectCard({ children, note }: { children: ReactNode; note: string }): React.ReactElement {
  return (
    <section className="card split">
      <div>
        <h2>Connect a wallet</h2>
        <p>{children}</p>
        <p className="dim small">{note}</p>
      </div>
      <div className="split-side">
        <ConnectButton primary />
        <p className="dim small">
          New here? <a href="#/how">How it works</a> needs no wallet.
        </p>
      </div>
    </section>
  );
}
