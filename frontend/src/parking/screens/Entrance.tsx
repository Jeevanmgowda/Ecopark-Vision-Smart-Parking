import { useEffect, useState } from "react";
import { ArrowUp, CloudOff, Maximize, Minimize } from "lucide-react";
import { Mark } from "../../ui/Logo";
import { countdown, link, lot, lots } from "../api";
import { Code } from "../PassCard";
import { Connection, LotPicker } from "../Shell";
import type { Snapshot } from "../types";

function FullScreen() {
  const [on, set] = useState(false);
  useEffect(() => {
    const change = () => set(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  if (!document.fullscreenEnabled) return null;
  const name = on ? "Leave full screen" : "Full screen";
  return (
    <button
      type="button"
      className="btn btn-plain btn-icon"
      aria-label={name}
      title={name}
      onClick={() =>
        void (on
          ? document.exitFullscreen()
          : document.documentElement.requestFullscreen()
        ).catch(() => undefined)
      }
    >
      {on ? <Minimize /> : <Maximize />}
    </button>
  );
}

/** A sign for a wall screen: always dark, readable from a moving car. */
export default function Entrance({ s }: { s: Snapshot }) {
  const next = s.free[0];
  const tone = !s.fresh ? "off" : next ? "open" : "full";
  const spare = s.bays.find((b) => b.id === next);
  return (
    <main className={"gate " + tone} data-theme="dark">
      <header className="gate-top">
        <Mark size={40} />
        <div className="grow">
          <h1>{s.config.name}</h1>
          <span>{s.source?.title || lots[lot]}</span>
        </div>
        <Connection s={s} />
        <LotPicker />
        <FullScreen />
      </header>
      <section className="gate-count">
        {s.fresh ? (
          <strong>{s.free.length}</strong>
        ) : (
          <CloudOff aria-hidden="true" />
        )}
        <h2>
          {!s.fresh
            ? "Please follow the attendant"
            : next
              ? s.free.length === 1
                ? "space available"
                : "spaces available"
              : "Car park full"}
        </h2>
        {!s.fresh && <p>Availability is not known right now.</p>}
        {s.fresh && next && (
          <p className="gate-next">
            <ArrowUp aria-hidden="true" />
            <span>
              Nearest space <b className="bayid">{next}</b>
              {!s.source && lot === "demo" && spare?.aisle && (
                <> {spare.aisle > 0.5 ? "first" : "second"} aisle, right</>
              )}
            </span>
          </p>
        )}
      </section>
      <section className="gate-code">
        {s.code ? (
          <>
            <Code
              value={
                (s.base || location.origin) +
                link("/driver") +
                "#check=" +
                s.code
              }
              size={320}
            />
            <div>
              <h2>Have a reservation?</h2>
              <p>Scan to check in, or enter this code.</p>
              <b className="num">{s.code}</b>
              <small>New code in {countdown(s.until - s.now)}</small>
            </div>
          </>
        ) : (
          <div>
            <h2>Have a reservation?</h2>
            <p>Show your pass to the attendant to check in.</p>
            <a className="btn btn-ghost" href={link("/staff")}>
              Staff sign-in to show the gate code
            </a>
          </div>
        )}
      </section>
    </main>
  );
}
