import { AttackTally } from "../components/AttackTally.tsx";
import { useDeployment } from "../components/Deployment.tsx";
import { ReaderMatrix } from "../components/ReaderMatrix.tsx";
import { ATTACKS, ATTACK_RUN } from "../lib/evidence.ts";
import { explorerTx } from "../lib/format.ts";
import { LIMITATIONS, NETWORK, PUBLIC_FACTS, TABLE_CAVEATS } from "../lib/visibility.ts";

/*
 * What is encrypted, who can read each number, what is public anyway, what the mixnet does and does not
 * cover, and what is known to be missing. A page for each.
 *
 * The copy is in `lib/visibility.ts` and tested there. This file is layout.
 */

export function Privacy(): React.ReactElement {
  return (
    <>
      <section>
        <ReaderMatrix notes />
      </section>
      <section className="card w6 fill">
        <h2>What the table does not say</h2>
        <Bullets items={TABLE_CAVEATS} />
      </section>
      <section className="card w6 fill">
        <h2>What is public</h2>
        <Bullets items={PUBLIC_FACTS} />
      </section>
    </>
  );
}

export function Network(): React.ReactElement {
  return (
    <>
      {NETWORK.map((part, index) => (
        <section key={part.title} className={index === NETWORK.length - 1 ? "card" : "card w6 fill"}>
          <h2>{part.title}</h2>
          {part.body === undefined ? null : <p>{part.body}</p>}
          {part.items === undefined ? null : <Bullets items={part.items} />}
        </section>
      ))}
    </>
  );
}

export function Limits(): React.ReactElement {
  return (
    <section className="card">
      <ul className="plain">
        {LIMITATIONS.map((limitation) => (
          <li key={limitation.title}>
            <h2>{limitation.title}</h2>
            <p>{limitation.detail}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Attacks(): React.ReactElement {
  const deployment = useDeployment();
  return (
    <section className="proof">
      <AttackTally />
      <div className="glass tries">
        <ul>
          {ATTACKS.map((attack) => (
            <li key={attack.tx}>
              <span>{attack.tried}</span>
              {deployment === undefined ? (
                <code>{attack.error}</code>
              ) : (
                <a
                  href={explorerTx(deployment.explorer, attack.tx)}
                  target="_blank"
                  rel="noreferrer noopener"
                  aria-label={`${attack.error}, view the refused transaction`}
                >
                  <code>{attack.error}</code>
                </a>
              )}
            </li>
          ))}
        </ul>
        <p className="dim small">
          Six of the {ATTACK_RUN.mined}. Each error links to the transaction the vault refused. The other{" "}
          {ATTACK_RUN.tried - ATTACK_RUN.mined} were tried as accounts nobody holds the key to, so they were simulated
          and not sent.
        </p>
      </div>
    </section>
  );
}

function Bullets({ items }: { items: readonly string[] }): React.ReactElement {
  return (
    <ul className="bullets">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}
