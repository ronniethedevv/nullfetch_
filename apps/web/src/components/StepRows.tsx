import { STEPS } from "../lib/steps.ts";

/** The six steps, each with what it makes public beside it. `full` uses the whole account of each. */
export function StepRows({ full = false }: { full?: boolean }): React.ReactElement {
  return (
    <ol className="rows">
      {STEPS.map((step, index) => (
        <li key={step.title} className="glass">
          <b className="idx">{`0${index + 1}`}</b>
          <span className="pill">{step.by}</span>
          <h3>{step.title}</h3>
          <p>{full ? step.body : step.brief}</p>
          <p className="public">
            <span>Public at this step</span>
            {step.visible}
          </p>
        </li>
      ))}
    </ol>
  );
}
