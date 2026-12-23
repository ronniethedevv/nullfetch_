import { CallTrack } from "../components/CallTrack.tsx";
import { Arrow } from "../components/Icons.tsx";
import { StepRows } from "../components/StepRows.tsx";

/** One call followed through, then the six steps in order with what each one makes public. */
export function How(): React.ReactElement {
  return (
    <>
      <section className="card">
        <h2>One call, from signature to settlement</h2>
        <CallTrack />
      </section>

      <header className="group">
        <h2>Step by step</h2>
        <p>
          What you set aside, what the app spends and what the seller earns are encrypted the whole way round. The price
          per call is the only money value anyone else can read.
        </p>
      </header>
      <StepRows full />

      <section className="card split">
        <div>
          <h2>Next</h2>
          <p>
            <a href="#/privacy">Who can see what</a> sets out every encrypted value and who holds the right to read it,
            along with the limitations. The <a href="/agent.html">agent console</a> runs step three on its own: paste a
            session string and send one signed call, with no wallet and nothing stored.
          </p>
        </div>
        <a className="btn primary" href="#/buyer">
          Start with a budget <Arrow />
        </a>
      </section>
    </>
  );
}
