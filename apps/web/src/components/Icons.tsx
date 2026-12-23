/** The mark: a ring with a stroke through it, the sign for null. */
export function Mark(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
      <circle cx="12" cy="12" r="8.2" />
      <path d="M4 20.5 20 3.5" />
    </svg>
  );
}

/** Drawn rather than typed: the arrow character is not in the latin subset of the font. */
export function Arrow(): React.ReactElement {
  return (
    <svg className="arrow" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 8h11M9 3.5 13.5 8 9 12.5" />
    </svg>
  );
}
