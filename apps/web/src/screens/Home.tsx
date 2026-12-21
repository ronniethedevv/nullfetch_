/** The first screen: what this is, and the two ways in. */
export function Home() {
  return (
    <>
      <div className="card hero">
        <h1>Prepaid API access with private balances</h1>
        <p>Sellers store no keys. You give each app its own budget.</p>
        <div className="row">
          <a className="btn primary" href="#/buyer">
            I use APIs
          </a>
          <a className="btn" href="#/seller">
            I sell an API
          </a>
        </div>
      </div>
      <div className="card">
        <h2>Before you start</h2>
        <p>
          Balances, budgets, usage and seller revenue are encrypted on chain. Only you can read your numbers, and only a
          seller can read their own revenue. <a href="#/privacy">Who can see what</a> sets out exactly what stays
          public, including the parts encryption does not cover.
        </p>
        <p>
          <a href="#/how">How it works</a> walks through the six steps, and the <a href="/agent.html">agent console</a>{" "}
          sends a signed call through a session without a wallet.
        </p>
      </div>
    </>
  );
}
