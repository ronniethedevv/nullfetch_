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
        For uploads below about 1.5 megabits a second, where calls get stuck. Nym then stops most of the filler that
        hides when you send, so someone watching your connection can tell more easily. The other side still does not see
        your address.
      </p>
    </>
  );
}
