import {
  ENCRYPTED_VALUES,
  LIMITATIONS,
  NETWORK,
  NEVER_GRANTED,
  PUBLIC_FACTS,
  TABLE_CAVEAT,
} from "../lib/visibility.ts";

/**
 * Lists everyone the contract lets read a value, in the same order as the architecture doc.
 *
 * An empty list is the interesting case, so it gets its own sentence rather than an empty cell.
 */
function readersSentence(readers: readonly string[]): string {
  if (readers.length === 0) {
    return "No account at all.";
  }
  if (readers.length === 1) {
    return `Only ${readers[0]}.`;
  }
  return `Only ${readers.slice(0, -1).join(", ")} and ${readers[readers.length - 1]}.`;
}

/**
 * What is encrypted, who can read each number, what is public anyway, and what the mixnet does
 * and does not cover.
 *
 * The copy is in `lib/visibility.ts` and tested there. This file is layout.
 */
export function Privacy() {
  return (
    <>
      <div className="card">
        <h1>Who can see what</h1>
        <p>
          Every amount in NullFetch is encrypted on chain except one: the price a seller charges per call. This page
          says which numbers are encrypted, who holds the right to read each one, and what anyone watching learns
          regardless.
        </p>
      </div>

      <div className="card">
        <h2>Encrypted values</h2>
        <table className="vis">
          <thead>
            <tr>
              <th scope="col">The value</th>
              <th scope="col">Who can read it</th>
            </tr>
          </thead>
          <tbody>
            {ENCRYPTED_VALUES.map((row) => (
              <tr key={row.what}>
                <th scope="row">{row.what}</th>
                <td>
                  <span>{readersSentence(row.readers)}</span>
                  {row.note === undefined ? null : <p className="dim small">{row.note}</p>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Not {NEVER_GRANTED.join(", not ")}. None of them holds a key to any row above, and the contract has no
          function that would give them one.
        </p>
        <p className="dim">{TABLE_CAVEAT}</p>
      </div>

      <div className="card">
        <h2>What is public</h2>
        <p>Encryption covers the amounts. It does not cover the fact that something happened.</p>
        <ul className="bullets">
          {PUBLIC_FACTS.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      </div>

      <div className="card">
        <h2>The network</h2>
        <p>
          Agents and the <a href="/agent.html">agent console</a> send their calls through the Nym mixnet, and the buyer
          app can send its chain reads the same way with the private routing switch. That is a separate layer from the
          encryption above, and it covers a different thing.
        </p>
        {NETWORK.map((part) => (
          <section key={part.title} className="part">
            <h3>{part.title}</h3>
            <p>{part.body}</p>
            {part.items === undefined ? null : (
              <ul className="bullets">
                {part.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      <div className="card">
        <h2>Known limitations</h2>
        <p>
          These are the gaps we know about. Each one is a consequence of a choice made in the design, not a bug waiting
          to be fixed.
        </p>
        <ul className="plain">
          {LIMITATIONS.map((limitation) => (
            <li key={limitation.title}>
              <h3>{limitation.title}</h3>
              <p>{limitation.detail}</p>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
