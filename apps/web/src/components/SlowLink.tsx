/**
 * The choice to send less cover traffic, in the words of what it costs.
 *
 * Off unless a person turns it on, and never suggested as the better setting: the filler is part of what hides when they
 * are sending. Used before a tunnel is built, because the client takes its settings once.
 */
export function SlowLink({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}): React.ReactElement {
  return (
    <>
      <label className="switch">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>My connection is slow</span>
      </label>
      <p className="dim small">
        Nym's client sends filler all the time, so that someone watching your connection cannot tell when you really
        send something. That needs about 1.5 megabits a second of upload, and with less, calls get stuck. Turning this
        on stops most of the filler. The other side still does not see your address, but someone watching your
        connection can tell more easily when you send.
      </p>
    </>
  );
}
