import { useEffect, useState } from "react";

const EVERY_MS = 15_000;

/** The time in seconds, kept up to date, so that a page left open notices when a deadline passes. */
export function useNow(): bigint {
  const [now, setNow] = useState(seconds);
  useEffect(() => {
    const timer = setInterval(() => setNow(seconds()), EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function seconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}
