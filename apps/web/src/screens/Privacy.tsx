import { ReaderMatrix } from "../components/ReaderMatrix.tsx";
import { LIMITATIONS, NETWORK, NEVER_GRANTED, PUBLIC_FACTS, TABLE_CAVEAT } from "../lib/visibility.ts";

/**
 * What is encrypted, who can read each number, what is public anyway, and what the mixnet does
 * and does not cover.
 *
 * The copy is in `lib/visibility.ts` and tested there. This file is layout.
 */
export function Privacy(): React.ReactElement {
  return (
    <>
      <section>
        <ReaderMatrix notes />
      </section>

      <section className="card w7 fill">
        <h2>What the table does and does not say</h2>
        <p>
          Not {NEVER_GRANTED.join(", not ")}. None of them holds a key to any encrypted row above, and the contract has
          no function that would give them one.
        </p>
        <p className="dim">{TABLE_CAVEAT}</p>
      </section>

      <section className="card w5 fill">
        <h2>What is public</h2>
        <p>Encryption covers the amounts. It does not cover the fact that something happened.</p>
        <ul className="bullets">
          {PUBLIC_FACTS.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      </section>

      <header className="group">
        <h2>The network</h2>
        <p>
          The <a href="/agent.html">agent console</a> sends its calls through the Nym mixnet, and the buyer app can send
          its chain reads the same way with the private routing switch. The agent tools connect directly. Routing is a
          separate layer from the encryption above, and it covers a different thing.
        </p>
      </header>
      {NETWORK.map((part) => (
        <section key={part.title} className="card w6 fill">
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

      <header className="group">
        <h2>Known limitations</h2>
        <p>
          These are the gaps we know about. Each one is a consequence of a choice made in the design, not a bug waiting
          to be fixed.
        </p>
      </header>
      <section className="card">
        <ul className="plain">
          {LIMITATIONS.map((limitation) => (
            <li key={limitation.title}>
              <h3>{limitation.title}</h3>
              <p>{limitation.detail}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
