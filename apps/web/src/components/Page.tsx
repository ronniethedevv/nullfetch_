import type { ReactNode } from "react";
import type { NavLink } from "../lib/nav.ts";

/** The pages of one section, above the title, where they stay put when the title changes. */
export function SectionNav({ links }: { links: readonly NavLink[] }): React.ReactElement | null {
  if (links.length === 0) return null;
  return (
    <nav className="tabs" aria-label="In this section">
      {links.map(({ href, label, current }) => (
        <a key={href} href={href} aria-current={current === true ? "page" : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

/**
 * One page of a section that needs a wallet.
 *
 * The section's other pages stay in place, out of sight. A transaction under way goes on, and its result and a form
 * half filled in are still there for someone who went to look at another page meanwhile.
 */
export function Page({ shown, children }: { shown: boolean; children: ReactNode }): React.ReactElement {
  return (
    <div className="page" hidden={!shown}>
      {children}
    </div>
  );
}
