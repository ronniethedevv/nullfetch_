import { useEffect, useRef } from "react";

const NAME = "nullfetch";
const HEX = "0123456789abcdef";
const DURATION_MS = 1_300;

/**
 * The name, large, resolving out of hex characters once as it comes into view.
 *
 * It writes to the text node rather than to state: thirty renders of a component to change one word
 * is work with nothing to show for it. The word is in the markup from the start, so without a script
 * or with reduced motion it is simply there.
 */
export function Wordmark(): React.ReactElement {
  const word = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const element = word.current;
    if (element === null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (): void => {
      const start = performance.now();
      const step = (): void => {
        const share = Math.min(1, (performance.now() - start) / DURATION_MS);
        const settled = Math.floor(share * (NAME.length + 1));
        element.textContent = [...NAME]
          .map((letter, index) => (index < settled ? letter : HEX[Math.floor(Math.random() * HEX.length)]))
          .join("");
        if (share < 1) timer = setTimeout(step, 45);
      };
      step();
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        run();
      },
      { threshold: 0.4 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      element.textContent = NAME;
    };
  }, []);

  return (
    <p className="wordmark">
      <span className="sr">NullFetch</span>
      <span ref={word} aria-hidden="true">
        {NAME}
      </span>
    </p>
  );
}
