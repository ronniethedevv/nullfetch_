import { TROUBLE } from "../lib/trouble.ts";

/** What can go wrong, with what to do about it beside it. */
export function TroubleTable(): React.ReactElement {
  return (
    <dl className="facts trouble">
      {TROUBLE.map(({ what, then }) => (
        <div key={what}>
          <dt>{what}</dt>
          <dd>{then}</dd>
        </div>
      ))}
    </dl>
  );
}
