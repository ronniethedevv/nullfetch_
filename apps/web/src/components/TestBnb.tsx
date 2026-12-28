import { useBalance } from "wagmi";
import type { Address } from "viem";
import { CHAIN } from "../config/wagmi.ts";

/** Under this a first visit does not get far: the way from no money to an approved app is about 0.0003 in fees. */
export const LOW_TEST_BNB = 500_000_000_000_000n;

/** BNB Chain's own list of the ways to get some. */
export const FREE_TEST_BNB = "https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/";

/**
 * Says that nothing here will work yet, before the first button is pressed and not after.
 *
 * The bot comes first because the web faucets, BNB Chain's and the ones it links to, all want real money in the
 * wallet, and somebody trying this out has none there.
 */
export function TestBnbNotice({ account }: { account: Address }): React.ReactElement | null {
  const { data } = useBalance({
    address: account,
    chainId: CHAIN.id,
    // It arrives from elsewhere, so nothing on this page can tell when.
    query: { refetchInterval: ({ state }) => (isLow(state.data?.value) ? 10_000 : false) },
  });
  if (!isLow(data?.value)) return null;
  return (
    <div className="notice warn">
      <p>
        <strong>Get a little test BNB first.</strong> Each transaction here pays the network a fee in it, and this
        wallet has {data?.value === 0n ? "none" : "almost none"}. It is free: ask BNB Chain&apos;s{" "}
        <Out href="https://t.me/bnbchain_official_bot">Telegram bot</Out> or{" "}
        <Out href="https://discord.gg/bnbchain">Discord</Out>. Its{" "}
        <Out href="https://www.bnbchain.org/en/testnet-faucet">web faucet</Out> works too, for a wallet that holds 0.002
        real BNB.
      </p>
    </div>
  );
}

export function isLow(balance: bigint | undefined): boolean {
  return balance !== undefined && balance < LOW_TEST_BNB;
}

export function Out({ href, children }: { href: string; children: string }): React.ReactElement {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}
