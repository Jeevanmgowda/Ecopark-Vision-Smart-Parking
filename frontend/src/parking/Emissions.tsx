import { useEffect, useState, type ReactNode } from "react";
import { ChartLine, Download } from "lucide-react";
import { BarChart, LineChart } from "../components/Charts";
import { EmptyState, Metric, Metrics, Skeleton } from "../ui/Bits";
import { Button } from "../ui/Button";
import "./emissions.css";

type Search = { arrivals: number; unguided: number; guided: number };
type History = {
  hours: (Search & { hour: number; observed: number })[];
  bands: (Search & { from: number })[];
  metres: number;
  litresPerSecond: number;
  kgPerSecond: number;
  assumptions: Record<string, number> & { currency: string };
};

const WITHOUT = "var(--series-2)";
const WITH = "var(--series-3)";
const periods = [
  [1, "24 hours"],
  [7, "7 days"],
  [30, "30 days"],
] as const;
const amount = (n: number) =>
  n.toLocaleString([], { maximumFractionDigits: n < 10 ? 2 : 0 });
const mass = (kg: number) =>
  kg >= 1000
    ? (kg / 1000).toLocaleString([], { maximumFractionDigits: 1 }) + " t"
    : kg >= 1
      ? amount(kg) + " kg"
      : (kg * 1000).toFixed(0) + " g";
const money = (n: number, currency: string) =>
  n.toLocaleString([], {
    style: "currency",
    currency,
    maximumFractionDigits: n < 100 ? 2 : 0,
  });
// The server groups by the viewer's local hour, so read these stamps as UTC.
const stamp = (hour: number, options: Intl.DateTimeFormatOptions) =>
  new Date(hour * 3600000).toLocaleString([], { ...options, timeZone: "UTC" });
const oclock = (h: number) => String(h).padStart(2, "0") + ":00";
const saved = (s: Search) => s.unguided - s.guided;

/** Total the hours into days, or leave them hourly for a single day. */
function group(hours: History["hours"], days: number) {
  const out = new Map<number, Search & { hour: number; observed: number }>();
  for (const h of hours) {
    const key = days > 1 ? Math.floor(h.hour / 24) * 24 : h.hour;
    const t = out.get(key) || {
      hour: key,
      observed: 0,
      arrivals: 0,
      unguided: 0,
      guided: 0,
    };
    t.observed += h.observed;
    t.arrivals += h.arrivals;
    t.unguided += h.unguided;
    t.guided += h.guided;
    out.set(key, t);
  }
  return [...out.values()];
}

function Legend() {
  return (
    <div className="keys">
      <span>
        <i style={{ background: WITHOUT }} />
        Without guidance
      </span>
      <span>
        <i style={{ background: WITH }} />
        With guidance
      </span>
    </div>
  );
}

function Slider({
  label,
  value,
  set,
  max,
  step = 1,
  unit = "%",
}: {
  label: string;
  value: number;
  set: (n: number) => void;
  max: number;
  step?: number;
  unit?: string;
}) {
  return (
    <label className="slider">
      <span>
        {label}
        <b>
          {value.toLocaleString()}
          {unit}
        </b>
      </span>
      <input
        type="range"
        min={0}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
      />
    </label>
  );
}

function Planner({ d }: { d: History }) {
  const [cars, setCars] = useState(300);
  const [occupancy, setOccupancy] = useState(80);
  const [following, setFollowing] = useState(80);
  const [electric, setElectric] = useState(10);
  const a = d.assumptions;
  const guided = d.metres / a.guided_speed_mps;
  const yearly = (full: number) => {
    const search = Math.min(
      a.max_search_seconds,
      a.base_search_seconds / Math.max(0.001, 1 - full / 100),
    );
    const trips = cars * 365 * (1 - electric / 100);
    return {
      without: trips * search,
      with:
        trips * (search + (following / 100) * (guided - search)),
    };
  };
  const now = yearly(occupancy);
  const seconds = now.without - now.with;
  const curve = Array.from({ length: 20 }, (_, i) => i * 5);
  const line = (key: "without" | "with") =>
    curve.map((x): [number, number, string] => [
      x,
      yearly(x)[key] * d.kgPerSecond,
      x + "% full",
    ]);
  return (
    <section className="card stack">
      <h2>Yearly planner</h2>
      <p>Try a scenario for your own lot. This does not use recorded data.</p>
      <div className="planner">
        <div className="stack">
          <Slider
            label="Cars per day"
            value={cars}
            set={setCars}
            max={2000}
            step={50}
            unit=""
          />
          <Slider
            label="Typical occupancy"
            value={occupancy}
            set={setOccupancy}
            max={95}
            step={5}
          />
          <Slider
            label="Drivers following the signs"
            value={following}
            set={setFollowing}
            max={100}
            step={5}
          />
          <Slider
            label="Electric cars"
            value={electric}
            set={setElectric}
            max={100}
            step={5}
          />
          <p role="status">
            <b className="large num">{mass(seconds * d.kgPerSecond)}</b>
            <br />
            CO₂ avoided per year, with{" "}
            {amount(seconds * d.litresPerSecond)} L of fuel worth{" "}
            {money(
              seconds * d.litresPerSecond * a.fuel_price_per_l,
              a.currency,
            )}
          </p>
        </div>
        <div>
          <div className="between">
            <h3>Modelled yearly CO₂ by how full the lot is</h3>
            <Legend />
          </div>
          <LineChart
            label="Yearly search emissions by occupancy, with and without guidance"
            yMin={0}
            yFmt={mass}
            xFmt={(v) => Math.round(v) + "%"}
            series={[
              { name: "Without guidance", color: WITHOUT, points: line("without") },
              { name: "With guidance", color: WITH, points: line("with") },
            ]}
          />
        </div>
      </div>
    </section>
  );
}

function Panel({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="card stack">
      <h2>{title}</h2>
      {children}
      <small>{note}</small>
    </section>
  );
}

export default function Emissions({ lot }: { lot: string }) {
  const [days, setDays] = useState<number>(1);
  const [d, show] = useState<History & { days: number }>();
  const [fail, error] = useState("");
  useEffect(() => {
    const stop = new AbortController();
    async function load() {
      if (document.hidden) return;
      const offset = -new Date().getTimezoneOffset();
      try {
        const res = await fetch(
          `/local/emissions?lot=${lot}&days=${days}&offset=${offset}`,
          { signal: stop.signal },
        );
        if (!res.ok) throw Error();
        show({ ...(await res.json()), days });
        error("");
      } catch {
        if (!stop.signal.aborted)
          error("Emissions data is unavailable. Retrying every minute.");
      }
    }
    load();
    const timer = setInterval(load, 60000);
    return () => {
      stop.abort();
      clearInterval(timer);
    };
  }, [lot, days]);

  if (!d)
    return fail ? (
      <p className="notice bad" role="alert">
        {fail}
      </p>
    ) : (
      <Skeleton height={360} />
    );
  const a = d.assumptions;
  const buckets = group(d.hours, d.days);
  const total = d.hours.reduce(
    (t, h) => ({
      arrivals: t.arrivals + h.arrivals,
      unguided: t.unguided + h.unguided,
      guided: t.guided + h.guided,
      observed: t.observed + h.observed,
    }),
    { arrivals: 0, unguided: 0, guided: 0, observed: 0 },
  );
  const seconds = saved(total);
  const co2 = seconds * d.kgPerSecond;
  const fuel = seconds * d.litresPerSecond;
  const name = (hour: number) =>
    d.days > 1
      ? stamp(hour, { day: "numeric", month: "short" })
      : stamp(hour, { hour: "2-digit", minute: "2-digit" });
  const start = d.hours[0]?.hour ?? 0;
  const running = (key: "unguided" | "guided") => {
    let sum = 0;
    return [
      [start, 0, "Start"] as [number, number, string],
      ...d.hours.map((h): [number, number, string] => [
        h.hour + 1,
        (sum += h[key]) * d.kgPerSecond,
        stamp(h.hour, {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }),
      ]),
    ];
  };
  const byHour = Array.from({ length: 24 }, (_, h) => ({
    label: oclock(h),
    value: d.hours
      .filter((x) => x.hour % 24 === h)
      .reduce((sum, x) => sum + saved(x) * d.kgPerSecond, 0),
  }));

  function download() {
    const rows = [
      "period_start,observed_minutes,arrivals,co2_kg_without,co2_kg_with,co2_kg_avoided,fuel_l_saved",
      ...buckets.map((b) =>
        [
          new Date(b.hour * 3600000).toISOString().slice(0, 16),
          (b.observed / 60).toFixed(1),
          b.arrivals,
          (b.unguided * d!.kgPerSecond).toFixed(4),
          (b.guided * d!.kgPerSecond).toFixed(4),
          (saved(b) * d!.kgPerSecond).toFixed(4),
          (saved(b) * d!.litresPerSecond).toFixed(4),
        ].join(","),
      ),
    ];
    const url = URL.createObjectURL(
      new Blob([rows.join("\n")], { type: "text/csv" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `emissions-${lot}-${d!.days}d.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="emissions stack">
      <div className="between">
        <div className="seg-group" role="group" aria-label="Period">
          {periods.map(([n, label]) => (
            <button
              key={n}
              type="button"
              className={"seg" + (days === n ? " active" : "")}
              aria-pressed={days === n}
              onClick={() => setDays(n)}
            >
              {label}
            </button>
          ))}
        </div>
        <Button variant="ghost" disabled={!buckets.length} onClick={download}>
          <Download /> Download CSV
        </Button>
      </div>
      {fail && <p className="notice bad" role="status">{fail}</p>}
      <Metrics>
        {[
          [
            "CO₂ avoided",
            mass(co2),
            total.unguided
              ? ((100 * seconds) / total.unguided).toFixed(0) +
                "% less than searching"
              : "No arrivals recorded yet",
          ],
          [
            "Fuel saved",
            amount(fuel) + " L",
            money(fuel * a.fuel_price_per_l, a.currency) + " for drivers",
          ],
          [
            "Search time avoided",
            amount(seconds / 60) + " min",
            total.arrivals
              ? (seconds / total.arrivals / 60).toFixed(1) + " min per car"
              : "–",
          ],
          [
            "Tree equivalent",
            amount((co2 / a.tree_kg_co2_per_year) * 365) + " days",
            "of one tree absorbing CO₂",
          ],
          [
            "Arrivals",
            total.arrivals.toLocaleString(),
            amount(total.observed / 3600) + " h of readings",
          ],
        ].map(([label, value, note]) => (
          <Metric key={label} label={label} value={value} note={note} />
        ))}
      </Metrics>
      {lot === "replay" && (
        <p className="notice" role="note">
          Do not read these totals as real savings. Camera replays play recorded
          days faster than real time, so far more cars arrive than in a real day.
        </p>
      )}
      <p className="muted">
        Arrivals are measured. Search time, fuel and CO₂ are modelled from them
        with the assumptions at the end of this page.
      </p>
      {!total.arrivals ? (
        <section className="card">
          <EmptyState icon={ChartLine} title="No arrivals in this period">
            <p>The charts fill in as cars park while this lot is running.</p>
          </EmptyState>
        </section>
      ) : (
        <>
          <section className="card stack">
            <div className="between">
              <h2>Total CO₂ from searching for a space</h2>
              <Legend />
            </div>
            <LineChart
              label="Running total of search emissions, with and without guidance"
              yMin={0}
              height={280}
              yFmt={mass}
              xFmt={(v) =>
                d.days === 7
                  ? stamp(Math.floor(v), { day: "numeric", month: "short", hour: "numeric" })
                  : name(d.days === 1 ? v : Math.floor(v))
              }
              series={[
                { name: "Without guidance", color: WITHOUT, points: running("unguided") },
                { name: "With guidance", color: WITH, points: running("guided") },
              ]}
            />
            <small>The gap between the lines is the CO₂ avoided.</small>
            <details>
              <summary>View as a table</summary>
              <div className="table-wrap" tabIndex={0} role="region" aria-label="Table">
                <table className="tbl">
                  <thead>
                    <tr>
                      {[
                        d.days > 1 ? "Day" : "Hour",
                        "Arrivals",
                        "Without guidance",
                        "With guidance",
                        "CO₂ avoided",
                        "Fuel saved",
                      ].map((x) => (
                        <th scope="col" key={x}>{x}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {buckets.map((b) => (
                      <tr key={b.hour}>
                        <td>{name(b.hour)}</td>
                        <td>{b.arrivals}</td>
                        <td>{mass(b.unguided * d.kgPerSecond)}</td>
                        <td>{mass(b.guided * d.kgPerSecond)}</td>
                        <td>{mass(saved(b) * d.kgPerSecond)}</td>
                        <td>{amount(saved(b) * d.litresPerSecond)} L</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>
          <div className="pair">
            <Panel
              title={"CO₂ avoided per " + (d.days > 1 ? "day" : "hour")}
              note="Only periods with recorded readings are shown."
            >
              <BarChart
                label="CO₂ avoided"
                color={WITH}
                fmt={mass}
                data={buckets.map((b) => ({
                  label: name(b.hour),
                  value: saved(b) * d.kgPerSecond,
                  sub: `${b.arrivals} arrivals, ${amount(b.observed / 60)} min of readings`,
                }))}
              />
            </Panel>
            <Panel
              title="CO₂ avoided per car, by how full the lot was"
              note="Guidance matters most when few spaces are left."
            >
              <BarChart
                label="CO₂ avoided per car"
                color={WITH}
                fmt={mass}
                data={d.bands.map((b) => ({
                  label: `${b.from}–${b.from + 20}%`,
                  value: b.arrivals
                    ? (saved(b) / b.arrivals) * d.kgPerSecond
                    : 0,
                  sub: `${b.arrivals} arrivals`,
                }))}
              />
            </Panel>
          </div>
          <Panel
            title="Time of day"
            note="Total CO₂ avoided in each hour of the day across this period, in your local time."
          >
            <BarChart
              label="CO₂ avoided"
              color={WITH}
              fmt={mass}
              data={byHour}
            />
          </Panel>
        </>
      )}
      <Planner d={d} />
      <section className="card stack">
        <h2>How this is estimated</h2>
        <p>
          These figures are modelled, not measured from exhausts. They assume
          every arriving driver follows the guidance and burns fuel.
          {lot === "demo" && " Demo lot traffic is simulated."}
        </p>
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Table">
          <table className="tbl">
            <tbody>
              {[
                [
                  "Arrivals",
                  "Each rise in occupied spaces between readings. A car leaving as another arrives in the same reading is missed.",
                ],
                [
                  "Search without guidance",
                  `${a.base_search_seconds} s ÷ share of free spaces, up to ${a.max_search_seconds / 60} min`,
                ],
                [
                  "Drive with guidance",
                  `${d.metres.toFixed(0)} m at ${a.guided_speed_mps} m/s`,
                ],
                ["Fuel while searching", `${a.crawl_fuel_lph} L per hour`],
                [
                  "CO₂ per litre",
                  `${a.co2_kg_per_l_petrol} kg petrol, ${a.co2_kg_per_l_diesel} kg diesel, ${Math.round(a.petrol_share * 100)}% petrol cars`,
                ],
                ["Fuel price", money(a.fuel_price_per_l, a.currency) + " per litre"],
                ["One tree absorbs", `${a.tree_kg_co2_per_year} kg CO₂ per year`],
              ].map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
