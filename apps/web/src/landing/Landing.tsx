import type { CSSProperties } from "react";
import { CallTrack } from "../components/CallTrack.tsx";
import { Header } from "../components/Header.tsx";
import { Arrow } from "../components/Icons.tsx";
import { ReaderMatrix } from "../components/ReaderMatrix.tsx";
import { StepRows } from "../components/StepRows.tsx";
import { readDeployment } from "../lib/deployment.ts";
import { ATTACKS, ATTACK_RUN } from "../lib/evidence.ts";
import { explorerAddress, explorerTx, shortAddress } from "../lib/format.ts";
import { ReaderPanel } from "./ReaderPanel.tsx";
import { Wordmark } from "./Wordmark.tsx";
import "./landing.css";

/**
 * The first page: what NullFetch is, how it works, and what it does not do.
 *
 * It ships no wallet code. Most people who open it are reading, and the wallet, the query cache and
 * the FHE SDK are several times the size of everything on it, so they load with the app instead. A
 * test follows the imports from here and fails if one of them comes back.
 *
 * The section ids are in-page anchors on a hash-routed site, so none of them may be the name of a
 * route. The same test checks that too.
 */

/** A literal, because the wagmi chain object would bring viem with it. */
const CHAIN_ID = 97;

export const SECTIONS = [
  { id: "steps", label: "Six steps" },
  { id: "call", label: "One call" },
  { id: "readers", label: "Who can see what" },
  { id: "sides", label: "Three ways in" },
  { id: "attacks", label: "Attacks" },
  { id: "limits", label: "Limits" },
  { id: "start", label: "Start" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

const LINKS = [
  { href: "#steps", label: "How it works" },
  { href: "#readers", label: "Who can see what" },
  { href: "#/providers", label: "Providers" },
  { href: "#/seller", label: "For sellers" },
  { href: "/agent.html", label: "Agent console" },
];

const BEAMS = [
  { x: 6, w: 16, a: 0.08, d: 1 },
  { x: 18, w: 14, a: 0.11, d: 4 },
  { x: 29, w: 17, a: 0.1, d: 2 },
  { x: 47.5, w: 5, a: 0.1, d: 6, lime: true },
  { x: 55, w: 16, a: 0.12, d: 3 },
  { x: 67, w: 18, a: 0.1, d: 7 },
  { x: 81, w: 14, a: 0.08, d: 5 },
];

const LIMITS = [
  {
    title: "Hide the way in and out",
    body: "Converting to cUSDC and back is public. Leaving a balance wrapped is what keeps it private.",
  },
  {
    title: "Settle disputes",
    body: "Inside your cap, the seller's count is what settles. It can never take more than the cap.",
  },
  {
    title: "Hide timing",
    body: "Batches name which apps had usage, so someone counting them can narrow a guess.",
  },
  {
    title: "Stop an app instantly",
    body: "The gate stops a few seconds after the revoke lands, or within about a minute if it loses sight of the chain.",
  },
  {
    title: "Hide the ledger",
    body: "The mixnet hides where a call came from. Who opened a session stays public.",
  },
];

const START = [
  { title: "Connect a wallet", body: "On BSC Testnet. Connecting reads nothing private." },
  { title: "Mint and deposit", body: "Mint the demo token, convert it, and move it into the vault." },
  { title: "Approve an app", body: "Choose the API, the cap and the expiry." },
  { title: "Copy the session string", body: "It is shown once. Hand it to your app or agent." },
];

function SectionHead({
  id,
  title,
  size,
  children,
}: {
  id: SectionId;
  title: React.ReactNode;
  size?: "big" | "huge";
  children?: React.ReactNode;
}): React.ReactElement {
  const number = SECTIONS.findIndex((section) => section.id === id) + 1;
  return (
    <header className={size === undefined ? "head" : `head ${size}`}>
      <span className="idx" aria-hidden="true">{`0${number}`}</span>
      <h2 id={`${id}-title`}>{title}</h2>
      {children === undefined ? null : <p>{children}</p>}
    </header>
  );
}

export function Landing(): React.ReactElement {
  const state = readDeployment(CHAIN_ID);
  const deployment = state.status === "ready" ? state.deployment : undefined;
  const vault = shortAddress(deployment?.vault ?? "0x…");

  return (
    <>
      <Header
        home="#top"
        links={LINKS}
        action={
          <a className="btn" href="#/buyer">
            Open the app
          </a>
        }
      />

      <main id="top" className="landing">
        <section className="hero wrap">
          <div className="beams" aria-hidden="true">
            {BEAMS.map((beam) => (
              <i
                key={beam.x}
                className={beam.lime === true ? "lime" : undefined}
                style={
                  {
                    "--x": `${beam.x}%`,
                    "--w": `${beam.w}%`,
                    "--a": beam.a,
                    "--d": `-${beam.d}s`,
                  } as CSSProperties
                }
              />
            ))}
          </div>
          <p className="kick">
            <i className="sig" aria-hidden="true" />
            <span>Live on BSC Testnet</span>
            <span>For buyers, sellers and agents</span>
          </p>
          <h1>
            Pay per API call. No account, no API key, no <span className="boxed">public record</span> of how much you
            use.
          </h1>
          <p className="lede">
            Approve each app once, with a spending limit. Its calls stay off the chain and settle as an encrypted total.
          </p>
          <p className="aside">Testnet only. The demo token mints on request.</p>
          <div className="hero-actions">
            <a className="btn" href="#/buyer">
              I use APIs <Arrow />
            </a>
            <a className="quiet-link" href="#/seller">
              I sell an API <Arrow />
            </a>
          </div>

          <ReaderPanel />

          <nav className="contents" aria-label="On this page">
            {SECTIONS.slice(0, -1).map((section, index) => (
              <a key={section.id} href={`#${section.id}`}>
                <b className="idx" aria-hidden="true">{`0${index + 1}`}</b>
                {section.label}
              </a>
            ))}
          </nav>
        </section>

        <section className="sec wrap" id="steps" aria-labelledby="steps-title">
          <SectionHead id="steps" title="Six steps, and what each one makes public" />
          <StepRows />
        </section>

        <section className="sec wrap" id="call" aria-labelledby="call-title">
          <SectionHead id="call" title="Follow one call from signature to settlement" />
          <CallTrack />
        </section>

        <section className="sec wrap" id="readers" aria-labelledby="readers-title">
          <SectionHead id="readers" title="Who can see what" size="big">
            One amount in NullFetch is public: the price a seller charges per call. The contract grants the right to
            read the others to the accounts marked here.
          </SectionHead>
          <ReaderMatrix />
          <p className="under">
            This is what the contract grants. The seller picks the settler key, which runs their gate. Anyone who can
            read a value can pass it on, and a threshold of Zama&apos;s KMS nodes can decrypt, which is how the protocol
            works. <a href="#/privacy">The full account</a> lists every limit.
          </p>
        </section>

        <section className="sec wrap" id="sides" aria-labelledby="sides-title">
          <SectionHead id="sides" title="One vault, three ways to use it" />
          <div className="plates">
            <article className="plate glass">
              <div className="shot" aria-hidden="true">
                <span className="fake-label">API</span>
                <span className="fake">NullFetch demo RPC</span>
                <div className="fake-pair">
                  <div>
                    <span className="fake-label">Cap, cUSDC</span>
                    <span className="fake num">5.000</span>
                  </div>
                  <div>
                    <span className="fake-label">Expires in</span>
                    <span className="fake">7 days</span>
                  </div>
                </div>
                <span className="fake fake-button">Approve</span>
                <span className="fake-label">The cap is encrypted before it is sent.</span>
              </div>
              <p>Buyers</p>
              <h3>A budget per app, not a key per app</h3>
              <p>
                Fund one balance, then cap each app, agent or teammate separately. Revoke one without touching the rest.
              </p>
              <a className="go" href="#/buyer">
                Approve an app <Arrow />
              </a>
            </article>

            <article className="plate glass">
              <pre className="shot">
                const gate = await <b>createGate</b>
                {`({
  chainId: ${CHAIN_ID},
  vault: "${vault}",
  apiId: 1n,
  publicOrigin,
  upstreamUrl,
  sessions,
  statePath: "./gate-state.json",
});

app.use(`}
                <b>createRequestHandler</b>(gate));
              </pre>
              <p>Sellers</p>
              <h3>Mount one request handler</h3>
              <p>
                The gate checks, counts and settles. It works on a bare Node server or on Express, and stores no
                customer keys.
              </p>
              <a className="go" href="#/seller">
                Register an API <Arrow />
              </a>
            </article>

            <article className="plate glass">
              <pre className="shot">
                const client = <b>createNullFetchClient</b>
                {`({
  session: process.env.NULLFETCH_SESSION,
  origin: "https://api.example.com",
  chainId: ${CHAIN_ID},
  vault: "${vault}",
});

const response = await `}
                <b>client.fetch</b>
                {`(
  "/v1/search",
  { method: "POST", body },
);`}
              </pre>
              <p>Agents</p>
              <h3>Pay for calls with no wallet</h3>
              <p>An agent holds one session string and signs with it. It can spend its own budget and nothing else.</p>
              <a className="go" href="/agent.html">
                Try the agent console <Arrow />
              </a>
            </article>
          </div>
        </section>

        <section className="sec wrap" id="attacks" aria-labelledby="attacks-title">
          <SectionHead id="attacks" title="What happened when we attacked the live vault">
            Each attempt was aimed at one numbered rule from the threat model, against the contract deployed on BSC
            Testnet, on {ATTACK_RUN.date}. The error beside each one links to the refused transaction.
          </SectionHead>
          <div className="proof">
            <div className="glass tally">
              <p>
                <strong className="num">{ATTACK_RUN.brokeARule}</strong>
                attacks that broke a rule
              </p>
              <div>
                <p>
                  <strong className="num">{ATTACK_RUN.tried}</strong>
                  attacks tried
                </p>
                <p>
                  <strong className="num">{ATTACK_RUN.mined}</strong>
                  mined as real transactions
                </p>
              </div>
            </div>
            <ul className="glass tries">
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
          </div>
        </section>

        <section className="sec wrap" id="limits" aria-labelledby="limits-title">
          <SectionHead id="limits" title="What it does not do">
            The gaps we know about. Each one follows from a choice made in the design.
          </SectionHead>
          <ol className="cards five">
            {LIMITS.map((limit, index) => (
              <li key={limit.title} className="glass">
                <b className="idx" aria-hidden="true">{`0${index + 1}`}</b>
                <h3>{limit.title}</h3>
                <p>{limit.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="sec wrap" id="start" aria-labelledby="start-title">
          <SectionHead
            id="start"
            size="huge"
            title={
              <>
                Start with a <span className="filled">budget</span>
              </>
            }
          />
          <ol className="cards four">
            {START.map((step, index) => (
              <li key={step.title} className="glass">
                <b className="idx" aria-hidden="true">{`0${index + 1}`}</b>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
          <div className="close">
            <a className="btn primary" href="#/buyer">
              Open the app <Arrow />
            </a>
            {deployment === undefined ? null : (
              <a
                className="glass check"
                href={explorerAddress(deployment.explorer, deployment.vault)}
                target="_blank"
                rel="noreferrer noopener"
              >
                <span>Or read the vault yourself</span>
                <code>{vault}</code>
              </a>
            )}
          </div>
        </section>
      </main>

      <footer className="wrap foot">
        <Wordmark />
        <div className="glass">
          <nav aria-label="Footer">
            <a href="#/how">How it works</a>
            <a href="#/privacy">Who can see what</a>
            <a href="#/providers">Providers</a>
            <a href="#/seller">For sellers</a>
            <a href="/agent.html">Agent console</a>
          </nav>
          <p>BNB Smart Chain testnet, chain {CHAIN_ID}. Test money only.</p>
        </div>
      </footer>
    </>
  );
}
