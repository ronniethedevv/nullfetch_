import { useCallback, useEffect, useRef, useState } from "react";
import { useConfig } from "wagmi";
import type { Hex } from "viem";
import { send } from "../lib/send.ts";
import type { Call, SendStep } from "../lib/send.ts";

export interface Sending {
  /** Sends a call, or whatever call `make` comes to. */
  send: (make: Call | (() => Promise<Call>)) => void;
  /** How far the last one has got, until it is over one way or the other. */
  step: SendStep | undefined;
  /** For `TxState`. */
  state: { pending: boolean; hash: Hex | undefined; error: Error | undefined; mined: boolean };
}

/** Sends calls from a card, one at a time, and runs `onMined` after each one that worked. */
export function useSend(onMined: () => void): Sending {
  const config = useConfig();
  const [step, setStep] = useState<SendStep | undefined>(undefined);
  const [hash, setHash] = useState<Hex | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [mined, setMined] = useState(false);
  const latest = useRef(onMined);
  useEffect(() => {
    latest.current = onMined;
  }, [onMined]);

  const start = useCallback(
    (make: Call | (() => Promise<Call>)): void => {
      setHash(undefined);
      setError(undefined);
      setMined(false);
      send(config, make, (next, sent) => {
        setStep(next);
        setHash(sent);
      })
        .then(
          () => {
            setMined(true);
            latest.current();
          },
          (reason: unknown) => setError(reason instanceof Error ? reason : new Error("Something went wrong.")),
        )
        .finally(() => setStep(undefined));
    },
    [config],
  );

  return { send: start, step, state: { pending: step !== undefined, hash, error, mined } };
}
