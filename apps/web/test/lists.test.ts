import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import type { ComponentProps, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "../src/config/wagmi.ts";
import { AppsCard } from "../src/screens/buyer/AppsCard.tsx";
import { ApisCard } from "../src/screens/seller/ApisCard.tsx";

function html(card: ReactElement): string {
  const inside = createElement(QueryClientProvider, { client: new QueryClient() }, card);
  return renderToStaticMarkup(createElement(WagmiProvider, { config: wagmiConfig, children: inside }));
}

const deployment = {} as ComponentProps<typeof AppsCard>["deployment"];
const reveal = {} as ComponentProps<typeof AppsCard>["reveal"];
const none = { deployment, sessions: [], apis: [], grace: 7_200n, onChanged: () => {} };

// The buyer's labels live there.
beforeAll(() => void vi.stubGlobal("localStorage", { getItem: () => null }));

/** Someone with a dozen apps was told "No apps yet" each time the page was opened, until the chain had answered. */
describe.each([
  {
    card: "a buyer's apps",
    empty: "No apps yet.",
    show: (state: State) => createElement(AppsCard, { ...none, reveal, ...state }),
  },
  {
    card: "a seller's listings",
    empty: "No listings yet.",
    show: (state: State) => createElement(ApisCard, { ...none, ...state }),
  },
])("the list of $card, with nothing in it", ({ empty, show }) => {
  it("says there are none only when the chain has said so", () => {
    expect(html(show({ reading: false, readFailed: false }))).toContain(empty);
    expect(html(show({ reading: true, readFailed: false }))).not.toContain(empty);
    expect(html(show({ reading: false, readFailed: true }))).not.toContain(empty);
  });

  it("says that it is being read, or that it could not be", () => {
    expect(html(show({ reading: true, readFailed: false }))).toMatch(/Reading your (apps|listings)\./);
    // A read that failed and is being tried again has failed, for anyone looking at the page.
    expect(html(show({ reading: true, readFailed: true }))).toContain("could not be read just now");
  });
});

interface State {
  reading: boolean;
  readFailed: boolean;
}
