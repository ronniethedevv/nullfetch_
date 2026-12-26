import { STEPS } from "../lib/steps.ts";

/** The six steps, each with what it makes public beside it, and the rest of the account behind a press. */
export function StepRows(): React.ReactElement {
  return (
    <ol className="rows">
      {STEPS.map((step, index) => (
        <li key={step.title} className="glass">
          <b className="idx">{`0${index + 1}`}</b>
          <span className="pill">{step.by}</span>
          <h3>{step.title}</h3>
          <div className="step">
            <p>{step.brief}</p>
            <details className="more">
              <summary>More</summary>
              <p>{step.more}</p>
            </details>
          </div>
          <p className="public">
            <span>Public at this step</span>
            {step.visible}
          </p>
        </li>
      ))}
    </ol>
  );
}
