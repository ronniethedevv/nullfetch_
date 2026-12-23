import { useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

const STEP: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * A tab list the way a keyboard expects one: Tab lands on the chosen tab and moves past the list,
 * and the arrow keys move within it.
 */
export function useTabs(count: number) {
  const [at, setAt] = useState(0);
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent): void => {
    const step = STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = (at + step + count) % count;
    setAt(next);
    buttons.current[next]?.focus();
  };

  return {
    at,
    /** For each tab's button. */
    tab: (index: number, panel: number = index) => ({
      type: "button" as const,
      role: "tab",
      id: `${id}-tab-${index}`,
      "aria-selected": index === at,
      "aria-controls": `${id}-panel-${panel}`,
      tabIndex: index === at ? 0 : -1,
      onClick: () => setAt(index),
      onKeyDown,
      ref: (element: HTMLButtonElement | null) => {
        buttons.current[index] = element;
      },
    }),
    /** For each panel. One panel that changes with the tab is named by whichever tab is chosen. */
    panel: (index: number, tab: number = index) => ({
      role: "tabpanel",
      id: `${id}-panel-${index}`,
      "aria-labelledby": `${id}-tab-${tab}`,
    }),
  };
}
