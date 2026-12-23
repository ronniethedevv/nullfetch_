/**
 * A soft light that follows the pointer across whichever card is under it.
 *
 * It sets two custom properties on that one element, once a frame, and the stylesheet does the rest.
 * Only for a real pointer: on a phone there is nothing to follow, and a card that lit up where a
 * finger last landed would look like a selection.
 */
export function startPointerLight(): void {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  let lit: HTMLElement | null = null;
  let frame = 0;
  let x = 0;
  let y = 0;

  const paint = (): void => {
    frame = 0;
    if (lit === null) return;
    const box = lit.getBoundingClientRect();
    lit.style.setProperty("--mx", `${x - box.left}px`);
    lit.style.setProperty("--my", `${y - box.top}px`);
  };

  window.addEventListener(
    "pointermove",
    (event) => {
      const over = event.target instanceof Element ? event.target.closest<HTMLElement>(".card, .glass") : null;
      if (lit !== null && lit !== over) {
        lit.style.removeProperty("--mx");
        lit.style.removeProperty("--my");
      }
      lit = over;
      x = event.clientX;
      y = event.clientY;
      if (lit !== null && frame === 0) frame = requestAnimationFrame(paint);
    },
    { passive: true },
  );
}
