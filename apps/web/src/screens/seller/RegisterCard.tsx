import { useState } from "react";
import type { Address } from "viem";
import { AmountField } from "../../components/AmountField.tsx";
import { TxState } from "../../components/Tx.tsx";
import { useSend } from "../../hooks/useSend.ts";
import { amountProblem, parseAmount } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { VAULT_ABI } from "../../lib/vault.ts";
import { checkListing, problemFor } from "../../lib/seller.ts";
import type { Deployment } from "../../lib/deployment.ts";

/**
 * Registering an API.
 *
 * Every rule the contract enforces is checked here first, because a revert costs the seller gas
 * and tells them nothing about which field was wrong. The price is the one money value in this
 * whole project that is public, and the card says so rather than letting a seller assume
 * otherwise from everything else being encrypted.
 */
export function RegisterCard({
  deployment,
  account,
  maxTextBytes,
  onRegistered,
}: {
  deployment: Deployment;
  account: Address;
  maxTextBytes: number;
  onRegistered: () => void;
}): React.ReactElement {
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [priceInput, setPriceInput] = useState("0.001");
  const [settler, setSettler] = useState<string>(account);
  const [touched, setTouched] = useState(false);

  const registration = useSend(() => {
    // Emptied, or a second press would list the same API twice.
    setName("");
    setEndpoint("");
    setTouched(false);
    onRegistered();
  });
  const price = parseAmount(priceInput, TOKEN_DECIMALS);
  const problems = checkListing({ name, endpoint, price, settler }, maxTextBytes);
  const show = (field: "name" | "endpoint" | "price" | "settler"): string | undefined =>
    touched ? problemFor(problems, field) : undefined;

  return (
    <section className="card">
      <div className="form-halves">
        <div>
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Weather data" />
          </label>
          {show("name") !== undefined && <p className="notice err small">{show("name")}</p>}

          <label>
            Endpoint
            <input
              value={endpoint}
              onChange={(event) => setEndpoint(event.target.value)}
              placeholder="https://nf.example.com"
            />
          </label>
          <p className="dim small">
            Where your gate will run, on an address of its own if your API already has customers. It cannot be changed
            later.
          </p>
          {show("endpoint") !== undefined && <p className="notice err small">{show("endpoint")}</p>}
        </div>

        <div>
          <AmountField label="Price per call in cUSDC" value={priceInput} onChange={setPriceInput} />
          <p className="dim small">
            For your cheapest route. The gate can charge a multiple for others. The price is public, and it is the only
            money value here that is.
          </p>
          {show("price") !== undefined && amountProblem(priceInput, TOKEN_DECIMALS) === undefined && (
            <p className="notice err small">{show("price")}</p>
          )}

          <label>
            Settler address
            <input value={settler} onChange={(event) => setSettler(event.target.value)} placeholder="0x…" />
          </label>
          <p className="dim small">
            The key your gate settles with. It pays gas and never holds your revenue, so a key of its own is safer than
            this wallet&apos;s, which is filled in to start with.
          </p>
          {show("settler") !== undefined && <p className="notice err small">{show("settler")}</p>}
        </div>
      </div>

      <button
        type="button"
        className="primary wide"
        disabled={registration.state.pending}
        onClick={() => {
          setTouched(true);
          if (problems.length > 0 || price === undefined) return;
          registration.send({
            address: deployment.vault,
            abi: VAULT_ABI,
            functionName: "registerApi",
            args: [name.trim(), endpoint.trim(), price, settler.trim()],
          });
        }}
      >
        Register
      </button>

      <TxState explorer={deployment.explorer} {...registration.state} done="API registered" />
      {registration.state.mined ? (
        <p>
          Buyers see it once your gate is running there and says what you sell. <a href="#/seller/gate">Run the gate</a>
        </p>
      ) : null}
    </section>
  );
}
