import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NavLink } from "../lib/nav.ts";
import { Mark } from "./Icons.tsx";

/** Where the capsule has room for its links. The same width as the media query in the stylesheet. */
const WIDE = "(min-width: 1080px)";

/**
 * The header every page shares: a floating capsule on a wide screen, a bar with a menu on a phone.
 *
 * It knows nothing about wallets, because the landing page and the agent console use it and neither
 * loads one. What sits at the end of it is passed in.
 */
export function Header({
  home,
  links,
  action,
  menuEnd,
}: {
  home: string;
  links: readonly NavLink[];
  action?: ReactNode;
  /** Shown under the links in the phone menu, for what the bar has no room for. */
  menuEnd?: ReactNode;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  // While the menu covers the page, the page behind it cannot be scrolled or tabbed into.
  useEffect(() => {
    if (!open) return;
    const page = document.querySelector("main");
    const wide = window.matchMedia(WIDE);
    const close = (): void => setOpen(false);
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      close();
      toggle.current?.focus();
    };
    page?.setAttribute("inert", "");
    document.documentElement.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    wide.addEventListener("change", close);
    return () => {
      page?.removeAttribute("inert");
      document.documentElement.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
      wide.removeEventListener("change", close);
    };
  }, [open]);

  return (
    <header className="bar">
      <div className="bar-in">
        <a className="brand" href={home} aria-label="NullFetch, home">
          <Mark />
          nullfetch
        </a>
        <nav id="menu" className={open ? "open" : undefined} aria-label="Pages">
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              aria-current={link.current === true ? "page" : undefined}
              onClick={() => setOpen(false)}
            >
              {link.label}
            </a>
          ))}
          {menuEnd === undefined ? null : <div className="menu-end">{menuEnd}</div>}
        </nav>
        {action}
        <button
          ref={toggle}
          type="button"
          className="menu"
          aria-expanded={open}
          aria-controls="menu"
          aria-label="Menu"
          onClick={() => setOpen(!open)}
        >
          <i aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
