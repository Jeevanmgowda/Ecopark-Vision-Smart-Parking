import { Button } from "../ui/Button";
import { useCallback, useEffect, useState } from "react";

type Score = {
  accuracy: number;
  false_occupied_rate: number;
  missed_occupied_rate: number;
};
type Status = {
  available: boolean;
  folders: string[];
  running: boolean;
  name: string;
  failed: boolean;
  log: string[];
  report: {
    installed: boolean;
    before: Score;
    after: Score;
    tested_on_unseen_days: boolean;
  } | null;
};
const percent = (x: number) => (100 * x).toFixed(1) + "%";
async function call(folder?: string) {
  const r = await fetch("/local/train", {
    method: folder ? "POST" : "GET",
    headers: { "X-Eco": "1", "Content-Type": "application/json" },
    body: folder ? JSON.stringify({ folder }) : undefined,
  });
  const data = await r.json();
  if (!r.ok)
    throw Error(
      typeof data.detail === "string"
        ? data.detail
        : "Use letters, digits, - and _ in the folder name.",
    );
  return data;
}

/** Trains a model for one camera from a folder of labelled data. Desktop app only. */
export default function Train() {
  const [s, set] = useState<Status>();
  const [pick, choose] = useState("");
  const [err, msg] = useState("");
  const load = useCallback(
    () =>
      call()
        .then(set)
        .catch((e) => msg(e.message)),
    [],
  );
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!s?.running) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [s?.running, load]);
  if (!s?.available) return err ? <p className="notice bad" role="alert">{err}</p> : null;
  const folder = pick || s.folders[0] || "";
  const r = s.report;
  return (
    <section className="card stack">
      <h2>Train on your own data</h2>
      {s.folders.length ? (
        <div className="row wrap">
          <select
            className="select grow"
            aria-label="Training folder"
            value={folder}
            disabled={s.running}
            onChange={(e) => choose(e.target.value)}
          >
            {s.folders.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <Button
            busy={s.running}
            onClick={async () => {
              msg("");
              try {
                await call(folder);
                await load();
              } catch (e) {
                msg((e as Error).message);
              }
            }}
          >
            {s.running ? "Training…" : "Train"}
          </Button>
        </div>
      ) : (
        <p>
          Put labelled photos or recordings in a folder inside{" "}
          <code>training_data</code>, then reload this page.
        </p>
      )}
      {err && <p className="notice bad" role="alert">{err}</p>}
      {r && (
        <>
          <p className="notice info" role="status">
            {r.installed
              ? `Installed the new model for ${s.name}. Reconnect the camera to use it.`
              : `Kept the current model for ${s.name}: the new one was not better.`}
            {!r.tested_on_unseen_days &&
              " Tested on under three days of data, so treat these scores as a rough guide."}
          </p>
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">Test spaces</th>
                <th scope="col">Current</th>
                <th scope="col">New</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["Accuracy", "accuracy"],
                  ["Free, shown as taken", "false_occupied_rate"],
                  ["Taken, shown as free", "missed_occupied_rate"],
                ] as const
              ).map(([label, k]) => (
                <tr key={k}>
                  <th scope="row">{label}</th>
                  <td>{percent(r.before[k])}</td>
                  <td>{percent(r.after[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {s.failed && <p className="notice bad" role="alert">{s.log.at(-1) || "Training failed."}</p>}
      {s.log.length > 0 && (
        <details open={s.running}>
          <summary>Training log</summary>
          <pre className="trainlog" tabIndex={0}>{s.log.join("\n")}</pre>
        </details>
      )}
    </section>
  );
}
