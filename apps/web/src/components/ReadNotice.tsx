import { useRouting } from "../hooks/useRouting.ts";

/**
 * Says that a chain read failed, when one did.
 *
 * Without it a failed read looks like an answer: the apps list empties, the API picker has
 * nothing in it, and the screen states as fact that there is nothing there. That was survivable
 * while the only cause was a flaky endpoint. Private routing makes it a switch anyone can throw,
 * so the difference between "nothing" and "not known" has to be on the screen.
 */
export function ReadNotice({ failed }: { failed: boolean }) {
  const routing = useRouting();
  if (!failed) return null;

  return (
    <div className="notice err">
      <p>
        {routing.state === "off"
          ? "The chain could not be read just now. Anything below is whatever was read before, and may be out of date."
          : "Chain reads are failing while private routing is on. Nothing fell back to a direct connection, so anything below is whatever was read before the switch went on."}
      </p>
    </div>
  );
}
