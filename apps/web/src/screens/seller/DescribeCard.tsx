import { CopyButton } from "../../components/Value.tsx";
import { DESCRIPTION_FILE } from "../../lib/seller.ts";

/** What a seller can say about their API, which buyers and their agents read before they pay for it. */
export function DescribeCard(): React.ReactElement {
  return (
    <section className="card halves">
      <div>
        <h2>Tell buyers what it does</h2>
        <p>
          Save this as <code>api.json</code> beside your settings and add <code>NF_DESCRIPTION=api.json</code> to them.
          With a description and one example, your API is on the main Providers list. Agents read them to know what to
          send.
        </p>
        <p className="dim small">
          All of it is public. The gate does not start if an example is not on your route list, so nobody is shown a
          call they cannot make.
        </p>
      </div>
      <div>
        <pre className="snippet">{DESCRIPTION_FILE}</pre>
        <CopyButton text={DESCRIPTION_FILE} label="Copy the file" />
      </div>
    </section>
  );
}
