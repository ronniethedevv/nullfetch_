import { Flow } from "../components/Flow.tsx";
import { STEPS } from "../lib/steps.ts";

/** The six steps, in order, with what each one makes public. */
export function How() {
  return (
    <>
      <div className="card">
        <h1>How it works</h1>
        <p>
          You fund one balance, then give each app, agent or teammate its own capped budget out of it. Apps sign every
          request, so no reusable secret ever reaches the seller, and the contract can never let a seller take more than
          you set aside.
        </p>
        <Flow />
      </div>

      <div className="card">
        <h2>Step by step</h2>
        <ol className="steps">
          {STEPS.map((step) => (
            <li key={step.title}>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
              <p className="dim small">Public at this step: {step.visible}</p>
            </li>
          ))}
        </ol>
      </div>

      <div className="card">
        <h2>Next</h2>
        <p>
          <a href="#/privacy">Who can see what</a> sets out every encrypted value and who holds the right to read it,
          along with the limitations. The <a href="/agent.html">agent console</a> runs step three on its own: paste a
          session string and send one signed call, with no wallet and nothing stored.
        </p>
        <p>
          <a className="btn primary" href="#/buyer">
            Start with a budget
          </a>
        </p>
      </div>
    </>
  );
}
