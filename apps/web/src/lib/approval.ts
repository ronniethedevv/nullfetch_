import type { Address, Hex } from "viem";
import type { OnStep, SendStep } from "./send.ts";

/** What an approval came to. */
export interface Opened {
  /** The session string, which is shown once. Empty when the app holds its own key. */
  session: string;
  endpoint: string;
  /** Asked for by an agent, which finds the session by itself. */
  toAgent: boolean;
}

export type Approval =
  { step: SendStep; hash?: Hex } | { step: "failed"; error: Error; hash?: Hex } | ({ step: "open" } & Opened);

export interface ApprovalStore {
  subscribe(listener: () => void): () => void;
  get(account: Address): Approval | undefined;
  /** `holdsKey` when this page made the key, so that it exists nowhere else. */
  start(account: Address, holdsKey: boolean, work: (onStep: OnStep) => Promise<Opened>): void;
  /** Lets go of it. After this a key is nowhere in the page. */
  clear(account: Address): void;
}

/**
 * The approval each account has under way, or the key it has not put away yet.
 *
 * It lives outside the screens, because a screen is taken down when someone follows a link and the money is
 * committed all the same. Kept in one, a key was lost by looking at another page for a moment while the approval was
 * being mined. It is only ever in memory, and closing the tab does lose it, so the browser asks first.
 */
export function createApprovalStore(
  page: Pick<Window, "addEventListener" | "removeEventListener"> | undefined,
): ApprovalStore {
  const approvals = new Map<Address, { approval: Approval; holdsKey: boolean }>();
  const listeners = new Set<() => void>();
  const warn = (event: Event): void => event.preventDefault();

  function set(account: Address, entry: { approval: Approval; holdsKey: boolean } | undefined): void {
    if (entry === undefined) approvals.delete(account);
    else approvals.set(account, entry);
    if ([...approvals.values()].some(wouldBeLost)) page?.addEventListener("beforeunload", warn);
    else page?.removeEventListener("beforeunload", warn);
    for (const listener of listeners) listener();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: (account) => approvals.get(account)?.approval,
    start(account, holdsKey, work) {
      let hash: Hex | undefined;
      const onStep: OnStep = (step, sent) => {
        hash = sent;
        set(account, { approval: { step, ...(sent === undefined ? {} : { hash: sent }) }, holdsKey });
      };
      onStep("preparing");
      work(onStep).then(
        (opened) => set(account, { approval: { step: "open", ...opened }, holdsKey }),
        (reason: unknown) => {
          const error = reason instanceof Error ? reason : new Error("Something went wrong.");
          set(account, {
            approval: { step: "failed", error, ...(hash === undefined ? {} : { hash }) },
            holdsKey: false,
          });
        },
      );
    },
    clear: (account) => set(account, undefined),
  };
}

function wouldBeLost({ approval: { step }, holdsKey }: { approval: Approval; holdsKey: boolean }): boolean {
  return holdsKey && (step === "wallet" || step === "mining" || step === "open");
}

export const approvalStore = createApprovalStore(typeof window === "undefined" ? undefined : window);
