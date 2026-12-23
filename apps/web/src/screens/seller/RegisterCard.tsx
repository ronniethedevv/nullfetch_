import { useState, useEffect } from "react";
import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import type { Address } from "viem";
import { TxState } from "../../components/Tx.tsx";
import { parseAmount } from "../../lib/format.ts";
import { TOKEN_DECIMALS } from "../../lib/token.ts";
import { CHAIN } from "../../config/rpc.ts";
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

  const write = useWriteContract();
  // The wallet returns a hash on broadcast, so neither the success line nor the refetch may hang
  // off the send. A refetch at that moment re-reads pre-transaction state, which left "Done" next
  // to a row that still said the session was live.
  const receipt = useWaitForTransactionReceipt({ hash: write.data });
  const settled = receipt.data?.status === "success" ? write.data : undefined;
  useEffect(() => {
    if (settled !== undefined) {
      onRegistered();
    }
  }, [settled, onRegistered]);
  const price = parseAmount(priceInput, TOKEN_DECIMALS);
  const problems = checkListing({ name, endpoint, price, settler }, maxTextBytes);
  const show = (field: "name" | "endpoint" | "price" | "settler"): string | undefined =>
    touched ? problemFor(problems, field) : undefined;

  return (
    <section className="card follow">
      <h2>Register an API</h2>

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
        Where buyers will send requests, which is where your gate will run. Give the gate an address of its own if your
        API already has customers. It cannot be changed once registered.
      </p>
      {show("endpoint") !== undefined && <p className="notice err small">{show("endpoint")}</p>}

      <label>
        Price per call in cUSDC
        <input inputMode="decimal" value={priceInput} onChange={(event) => setPriceInput(event.target.value)} />
      </label>
      <p className="dim small">
        What your cheapest route costs. The gate can charge a whole multiple of it for the others.
      </p>
      {show("price") !== undefined && <p className="notice err small">{show("price")}</p>}

      <label>
        Settler address
        <input value={settler} onChange={(event) => setSettler(event.target.value)} placeholder="0x…" />
      </label>
      <p className="dim small">
        The key your server uses to settle usage. It signs settlements and pays their gas, and it never needs to hold
        your revenue, so it can be a key you rotate without touching this listing.
      </p>
      {show("settler") !== undefined && <p className="notice err small">{show("settler")}</p>}

      <button
        type="button"
        className="primary wide"
        disabled={write.isPending || receipt.isLoading}
        onClick={() => {
          setTouched(true);
          if (problems.length > 0 || price === undefined) return;
          write.writeContract({
            address: deployment.vault,
            abi: VAULT_ABI,
            functionName: "registerApi",
            args: [name.trim(), endpoint.trim(), price, settler.trim() as Address],
            chainId: CHAIN.id,
          });
        }}
      >
        Register
      </button>

      <p className="notice">
        The price per call is public, and it is the only money value in NullFetch that is. Your revenue, every
        buyer&apos;s balance and every amount spent stay encrypted.
      </p>

      <TxState
        explorer={deployment.explorer}
        hash={write.data}
        pending={write.isPending || receipt.isLoading}
        error={write.error ?? receipt.error}
        mined={receipt.data?.status}
        done="API registered"
      />
    </section>
  );
}
