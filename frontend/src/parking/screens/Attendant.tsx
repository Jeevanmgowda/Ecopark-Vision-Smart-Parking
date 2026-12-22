import { ArrowUpRight, Monitor } from "lucide-react";
import { Metric, Metrics } from "../../ui/Bits";
import { link } from "../api";
import { LostNotice } from "../Shell";
import type { Action, Attempt, Snapshot } from "../types";
import { Activity, Reservations, Verifier, flagged } from "./Reservations";

export default function Attendant({
  s,
  act,
  attempt,
}: {
  s: Snapshot;
  act: Action;
  attempt: Attempt;
}) {
  const count = (state: string) => s.active.filter((p) => p.state === state).length;
  return (
    <main className="page stack loose">
      <LostNotice s={s} />
      <div className="section-head desk-head">
        <h1>Attendant desk</h1>
        <a
          href={link("/display")}
          target="_blank"
          className="btn btn-ghost"
          aria-label="Open entrance display"
          title="Open entrance display"
        >
          <Monitor />
          <span>Open entrance display</span>
          <ArrowUpRight />
        </a>
      </div>
      <div className="desk">
        <Verifier s={s} attempt={attempt} />
        <div className="stack">
          <Metrics>
            <Metric
              label="Expected"
              value={s.active.filter((p) => !p.checked).length}
            />
            <Metric label="Checked in" value={count("checked")} />
            <Metric label="Parked" value={count("parked")} />
            <Metric
              label="Needs attention"
              value={s.active.filter((p) => flagged(p, s)).length}
            />
          </Metrics>
          <Reservations s={s} act={act} title="Arrivals" />
          <Activity s={s} />
        </div>
      </div>
    </main>
  );
}
