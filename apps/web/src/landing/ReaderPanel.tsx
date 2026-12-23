import { HiddenValue } from "../components/Value.tsx";
import { useTabs } from "../hooks/useTabs.ts";

type Reader = "buyer" | "seller" | "others";

const READERS: readonly { reader: Reader; label: string; sees: string; icon: React.ReactElement }[] = [
  {
    reader: "buyer",
    label: "You, the buyer",
    sees: "Your balance, what you set aside and what the app has spent. One signature unlocks them for 24 hours. The seller's revenue stays closed to you.",
    icon: (
      <>
        <circle cx="8" cy="5.4" r="2.7" />
        <path d="M2.8 14c.6-3 2.5-4.4 5.2-4.4s4.6 1.4 5.2 4.4" />
      </>
    ),
  },
  {
    reader: "seller",
    label: "The seller",
    sees: "This session's budget and spending, through the settler key that runs their gate, and their own revenue. Your balance stays closed to them.",
    icon: (
      <>
        <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
        <rect x="2" y="9" width="12" height="4.5" rx="1" />
        <path d="M4.8 4.8h.01M4.8 11.3h.01" />
      </>
    ),
  },
  {
    reader: "others",
    label: "Everyone else",
    sees: "That a session exists, which API it pays, and when its batches settle. No amounts.",
    icon: (
      <>
        <circle cx="8" cy="8" r="6" />
        <path d="M2 8h12M8 2c2 1.8 2.8 3.8 2.8 6S10 12.2 8 14C6 12.2 5.2 10.2 5.2 8S6 3.8 8 2z" />
      </>
    ),
  },
];

/** Sample figures, and who the contract lets read each. The panel says that they are samples. */
const FIGURES: readonly { label: string; value: string; readers: readonly Reader[] }[] = [
  { label: "Your balance", value: "42.500", readers: ["buyer"] },
  { label: "Set aside", value: "5.000", readers: ["buyer", "seller"] },
  { label: "Spent so far", value: "3.214", readers: ["buyer", "seller"] },
  { label: "Seller's revenue", value: "118.060", readers: ["seller"] },
];

/**
 * A real handle: what `confidentialBalanceOf` returned for the demo buyer on the live vault. It is
 * the one in the README, where the command to read it again is printed above it.
 */
const HANDLE = "0xc402640fadc4b4773c97738425a7f0445cfa76957eff00000000000000610500";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const SPENT = [0.31, 0.74, 1.2, 1.66, 2.3, 2.81, 3.214];
const BUDGET = 5;

const WIDTH = 560;
const HEIGHT = 150;
const x = (day: number): number => (day + 0.5) * (WIDTH / DAYS.length);
const y = (amount: number): number => HEIGHT - (amount / (BUDGET * 1.12)) * HEIGHT;

/** With the numbers, spending against the budget. Without them, only when each batch landed. */
function Chart({ readable }: { readable: boolean }): React.ReactElement {
  const line = SPENT.map((amount, day) => `${day === 0 ? "M" : "L"}${x(day)} ${y(amount).toFixed(1)}`).join("");
  const label = readable
    ? `Spending rises from ${SPENT[0]} to ${SPENT[SPENT.length - 1]} cUSDC over seven days, under a budget of ${BUDGET}`
    : "Only the time of each settlement batch is visible, one a day for seven days";

  return (
    <svg className="plot" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <defs>
        <linearGradient id="spent-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="plot-from" />
          <stop offset="1" className="plot-to" />
        </linearGradient>
      </defs>
      {[37, 75, 112].map((height) => (
        <path key={height} className="plot-grid" d={`M0 ${height}H${WIDTH}`} />
      ))}
      {readable ? (
        <>
          <path className="plot-budget" d={`M0 ${y(BUDGET).toFixed(1)}H${WIDTH}`} />
          <path d={`${line}L${x(6)} ${HEIGHT}L${x(0)} ${HEIGHT}Z`} fill="url(#spent-fill)" />
          <path className="plot-spent" d={line} />
        </>
      ) : (
        DAYS.map((day, index) => <path key={day} className="plot-batch" d={`M${x(index)} 18V${HEIGHT}`} />)
      )}
    </svg>
  );
}

/**
 * One session, seen by three readers.
 *
 * This is the product's whole claim in one control: the same numbers, and who gets them. A figure
 * the reader cannot have shows dots, as it does in the app, never a made-up number.
 */
export function ReaderPanel(): React.ReactElement {
  const { at, tab, panel } = useTabs(READERS.length);
  const { reader, sees } = READERS[at] ?? { reader: "others", sees: "" };
  const readable = reader !== "others";

  return (
    <div className="panel">
      <div className="panel-side">
        <p id="panel-as">Look at it as</p>
        <div className="panel-tabs" role="tablist" aria-labelledby="panel-as">
          {READERS.map((entry, index) => (
            <button key={entry.reader} {...tab(index, 0)}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                {entry.icon}
              </svg>
              {entry.label}
            </button>
          ))}
        </div>
        <div className="panel-public">
          <p>Public to all three</p>
          <ul>
            <li>Price per call: 0.001</li>
            <li>Which API is paid</li>
            <li>When batches settle</li>
          </ul>
        </div>
      </div>

      <div className="panel-main" {...panel(0, at)}>
        <div className="panel-top">
          <h2>
            <i className="sig" aria-hidden="true" />
            One session, one API
          </h2>
          <span className="pill">Demo, sample data</span>
        </div>

        <dl className="kpis">
          {FIGURES.map((figure) => {
            const open = figure.readers.includes(reader);
            return (
              <div key={figure.label} className="inset">
                <dt>{figure.label}</dt>
                <dd>
                  {open ? (
                    <>
                      <span className="num">{figure.value}</span> <small>cUSDC</small>
                    </>
                  ) : (
                    <HiddenValue label="encrypted" />
                  )}
                </dd>
                <dd className="kpi-state">{open ? "Readable" : "Encrypted"}</dd>
              </div>
            );
          })}
        </dl>

        <div className="panel-mid">
          <div className="inset">
            <div className="panel-head">
              <h3>Last call</h3>
              <span>4/4</span>
            </div>
            <ol className="checks">
              <li>The app signed the request with its session key</li>
              <li>The gate checked the signature and the session</li>
              <li>The call was counted and answered</li>
              <li>The running total settled, encrypted</li>
            </ol>
          </div>
          <div className="inset">
            <div className="panel-head">
              <h3>{readable ? "Spent against the budget" : "Settlement batches, times only"}</h3>
              {readable ? (
                <ul className="plot-key">
                  <li>Spent</li>
                  <li>Set aside</li>
                </ul>
              ) : null}
            </div>
            <Chart readable={readable} />
            <div className="plot-days" aria-hidden="true">
              {DAYS.map((day) => (
                <span key={day}>{day}</span>
              ))}
            </div>
          </div>
        </div>

        <div className="panel-foot">
          <div className="inset">
            <h3>What this reader gets</h3>
            <p>{sees}</p>
          </div>
          <div className="inset">
            <h3>What the chain stores for a balance</h3>
            <p className="mono">{HANDLE}</p>
            <p>A handle, not a number. This one came from the live vault.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
