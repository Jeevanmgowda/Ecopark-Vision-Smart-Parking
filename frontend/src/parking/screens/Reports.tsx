import { ChartLine, Download } from "lucide-react";
import { LineChart } from "../../components/Charts";
import { EmptyState } from "../../ui/Bits";
import { clock, hosted, lot, lots, percent } from "../api";
import type { Snapshot } from "../types";

const names: Record<string, string> = {
  ensemble: "Ensemble",
  cnn: "CNN",
  hog_svm: "HOG-SVM",
  threshold: "Threshold",
};

const span = (n: number) => {
  const m = Math.round(n / 60);
  return m < 1 ? "under a minute" : m === 1 ? "1 minute" : m < 90 ? m + " minutes" : Math.round(m / 60) + " hours";
};

export function OccupancyHistory({ s, height = 240 }: { s: Snapshot; height?: number }) {
  const t = (v: number) =>
    new Date(v * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (s.stats.length < 2)
    return (
      <EmptyState icon={ChartLine} title="Not enough readings yet">
        <p>A reading is stored every 10 seconds while the lot is running.</p>
      </EmptyState>
    );
  return (
    <LineChart
      label={`Occupied spaces from ${clock(s.stats[0].ts)} to ${clock(s.stats.at(-1)!.ts)}`}
      height={height}
      yMin={0}
      yMax={Math.max(...s.stats.map((r) => r.capacity))}
      yFmt={(v) => String(Math.round(v))}
      xFmt={t}
      series={[
        {
          name: "Occupied",
          color: "var(--series-1)",
          points: s.stats.map((r) => [r.ts, r.used, clock(r.ts)]),
        },
      ]}
    />
  );
}

export default function Reports({ s }: { s: Snapshot }) {
  const first = s.stats[0],
    last = s.stats.at(-1);
  return (
    <div className="stack">
      <section className="card stack">
        <div className="section-head">
          <div>
            <h2>Occupied spaces</h2>
            <p>
              {s.source?.title || lots[lot]}, measured
              {first && last ? ` over the last ${span(last.ts - first.ts)}` : ""}
            </p>
          </div>
          <a className="btn btn-ghost" href={"/local/export?lot=" + lot}>
            <Download /> Download CSV
          </a>
        </div>
        <OccupancyHistory s={s} height={280} />
        {s.stats.length > 1 && (
          <details>
            <summary>Show the latest readings as a table</summary>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col" className="right">Occupied</th>
                    <th scope="col" className="right">Available</th>
                    <th scope="col" className="right">Capacity</th>
                  </tr>
                </thead>
                <tbody>
                  {s.stats.slice(-20).reverse().map((r) => (
                    <tr key={r.ts}>
                      <td>{clock(r.ts)}</td>
                      <td className="right">{r.used}</td>
                      <td className="right">{r.free}</td>
                      <td className="right">{r.capacity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>
      <section className="card stack">
        <div className="section-head">
          <div>
            <h2>Detection accuracy</h2>
            <p>
              Measured on{" "}
              {s.models.ensemble?.n?.toLocaleString("en-US") ?? ""} real
              parking-space photos kept out of training.
            </p>
          </div>
        </div>
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Detection accuracy">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">Method</th>
                {["Accuracy", "Precision", "Recall", "F1"].map((x) => (
                  <th scope="col" className="right" key={x}>
                    {x}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(s.models).map(([k, m]) => (
                <tr key={k}>
                  <th scope="row" className="nowrap">
                    {names[k] || k}
                  </th>
                  {[m.accuracy, m.precision, m.recall, m.f1].map((v, i) => (
                    <td className="right" key={i}>
                      {percent(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <small>
          Occupied is the positive class. The ensemble uses 65% CNN and 35%
          HOG-SVM at a 0.61 cutoff. Results on your own camera vary with light
          and location.
        </small>
      </section>
      {!hosted && (
        <section className="card between">
          <div>
            <h2>Emissions</h2>
            <p className="muted">
              The CO₂, fuel and search time that guidance is estimated to avoid.
            </p>
          </div>
          <a className="btn btn-ghost" href="#Emissions">
            Open emissions
          </a>
        </section>
      )}
    </div>
  );
}
