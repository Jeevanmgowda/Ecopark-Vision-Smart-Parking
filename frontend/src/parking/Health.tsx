import { useCallback, useEffect, useState } from "react";
import { CircleCheckBig } from "lucide-react";
import { EmptyState, Skeleton } from "../ui/Bits";
import { Button } from "../ui/Button";
import { api, day } from "./api";

type Failure = {
  id: string;
  source: string;
  kind: string;
  place: string;
  message: string;
  last: number;
  count: number;
};
const sources: Record<string, string> = {
  server: "Server",
  camera: "Camera",
  browser: "Visitor’s browser",
};

/** Failures grouped by cause, from every visitor and server instance. */
export default function Health() {
  const [list, show] = useState<Failure[]>();
  const [release, name] = useState("");
  const [err, fail] = useState("");
  const load = useCallback(async () => {
    try {
      const [errors, health] = await Promise.all([api("errors"), api("health")]);
      show(errors);
      name(health.release);
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <section className="card stack">
      <div className="section-head">
        <h2>Recent errors</h2>
        <Button variant="ghost" onClick={load}>
          Check again
        </Button>
      </div>
      <p className="muted">
        Errors are kept for 30 days without names, emails or passwords.
        {release && ` Running release ${release}.`}
      </p>
      {err && (
        <p className="notice bad" role="alert">
          {err}
        </p>
      )}
      {!list && !err && <Skeleton height={120} />}
      {list && !list.length && (
        <EmptyState icon={CircleCheckBig} title="No errors recorded">
          <p>Problems on the server, the camera or a visitor’s browser appear here.</p>
        </EmptyState>
      )}
      {!!list?.length && (
        <div className="table-wrap">
          <table className="tbl records">
            <thead>
              <tr>
                <th scope="col">Problem</th>
                <th scope="col">Where</th>
                <th scope="col">Times</th>
                <th scope="col">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id}>
                  <td>
                    <strong>{e.kind}</strong>
                    {e.message && <div className="muted">{e.message}</div>}
                  </td>
                  <td data-label="Where">
                    {sources[e.source] ?? e.source}
                    {e.place && `, ${e.place}`}
                  </td>
                  <td data-label="Times">{e.count}</td>
                  <td data-label="Last seen">{day(e.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
