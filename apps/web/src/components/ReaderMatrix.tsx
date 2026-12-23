import { ENCRYPTED_VALUES, READER_COLUMNS, readableBy } from "../lib/visibility.ts";

/**
 * Who can read each value, as a dot per reader.
 *
 * The encrypted rows come from the table the tests hold to the architecture doc. The price per call
 * is added underneath because it is the one amount that is not encrypted, and a table of what is
 * hidden that left out what is not would be half an answer.
 */
export function ReaderMatrix({ notes = false }: { notes?: boolean }): React.ReactElement {
  const rows = [
    ...ENCRYPTED_VALUES.map((row) => ({ what: row.what, note: row.note, readable: readableBy(row) })),
    {
      what: "The price per call",
      note: "The one amount that is not encrypted. The seller sets it when they list.",
      readable: READER_COLUMNS.map(() => true),
    },
  ];

  return (
    <>
      <div className="glass matrix">
        <table>
          <thead>
            <tr>
              <th scope="col">The value</th>
              {READER_COLUMNS.map((column) => (
                <th key={column.label} scope="col">
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.what}>
                <th scope="row">
                  <strong>{row.what}</strong>
                  {notes && row.note !== undefined ? <span>{row.note}</span> : null}
                </th>
                {READER_COLUMNS.map((column, index) => (
                  <td key={column.label} data-reader={column.label}>
                    <i className={row.readable[index] === true ? "dot yes" : "dot"} aria-hidden="true" />
                    <span className="sr">{row.readable[index] === true ? "Can read it" : "Cannot read it"}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="legend" aria-hidden="true">
        <span>
          <i className="dot yes" />
          Can read it
        </span>
        <span>
          <i className="dot" />
          Sees a handle, not a number
        </span>
      </p>
    </>
  );
}
