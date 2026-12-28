import { CallTrack } from "../components/CallTrack.tsx";
import { Arrow } from "../components/Icons.tsx";
import { StepRows } from "../components/StepRows.tsx";
import { TroubleTable } from "../components/TroubleTable.tsx";

/** One call followed through, then the six steps in order, and then what to do when one goes wrong. */
export function How(): React.ReactElement {
  return (
    <>
      <section className="card">
        <h2>One call, from signature to settlement</h2>
        <CallTrack />
      </section>

      <header className="group">
        <h2>Step by step</h2>
      </header>
      <StepRows />

      <section className="card">
        <h2>If something goes wrong</h2>
        <TroubleTable />
      </section>

      <section className="card split">
        <p>
          The <a href="/agent.html">agent console</a> runs step three on its own: paste a session string and send one
          signed call, with no wallet.
        </p>
        <a className="btn primary" href="#/buyer">
          Start with a budget <Arrow />
        </a>
      </section>
    </>
  );
}
