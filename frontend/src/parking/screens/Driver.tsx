import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CarFront,
  History,
  MapPinned,
  Navigation,
  Ticket,
  UserRound,
} from "lucide-react";
import { EmptyState, StatusBadge } from "../../ui/Bits";
import { Button } from "../../ui/Button";
import { toast } from "../../ui/messages";
import Account, { accountTitle } from "../Account";
import { countdown, day, lot, lots } from "../api";
import ParkingMap from "../ParkingMap";
import PassCard from "../PassCard";
import { LostNotice } from "../Shell";
import { Sign } from "../Sign";
import type { Action, Attempt, Bay, Snapshot } from "../types";

// eslint-disable-next-line react/only-export-components
export const driverTabs = [
  ["", "Parking", MapPinned],
  ["passes", "My passes", Ticket],
  ["account", "Account", UserRound],
] as const;

/** On phones the tab bar is the only way to the account, so it says "Sign in" until someone has. */
export function DriverTabs({
  page,
  s,
  signIn,
}: {
  page: string;
  s: Snapshot;
  signIn?: boolean;
}) {
  return driverTabs.map(([hash, name, Icon]) => (
    <a
      key={hash}
      href={"#" + hash}
      aria-current={page === hash ? "page" : undefined}
    >
      <Icon aria-hidden="true" />
      {hash === "account" && signIn && !s.profile ? "Sign in" : name}
      {hash === "" && s.booking && <i className="dot" title="Active pass" />}
    </a>
  ));
}

function directions(b: Bay, simulated: boolean) {
  return simulated && b.aisle
    ? `From the entry, take the ${b.aisle > 0.5 ? "first" : "second"} aisle on the right. ${b.distance} m.`
    : "Find it on the camera map.";
}

/** Without a trained model the service only repeats the current count, which the sign shows. */
function Forecast({ s }: { s: Snapshot }) {
  if (!s.forecast || !s.forecastModel || !s.fresh) return null;
  return (
    <section className="card forecast">
      <h2>In an hour</h2>
      <p>
        About <b className="num">{s.forecast[2]}</b> spaces free
      </p>
      <small>Predicted by a demand model trained for {s.forecastModel}.</small>
    </section>
  );
}

function Parking({
  s,
  act,
  code,
}: {
  s: Snapshot;
  act: Action;
  code: string;
}) {
  const [picked, pick] = useState("");
  const b = s.booking;
  const wish = s.profile?.preference;
  const sel = b
    ? b.bay
    : s.free.includes(picked)
      ? picked
      : s.free.find((x) => x.startsWith(wish + "-")) || s.free[0];
  const target = s.bays.find((x) => x.id === sel);
  const simulated = !s.source && lot === "demo";

  // The chosen space went to someone else while the driver was deciding.
  const gone = !!picked && !b && s.fresh && !s.free.includes(picked);
  useEffect(() => {
    if (!gone) return;
    toast(`${picked} was just taken. Showing the nearest free space.`, "warn");
    pick("");
  }, [gone, picked]);

  const barred = !s.config.accepting
    ? "Reservations are paused by the administrator."
    : !s.config.guests && !s.profile
      ? "Sign in to reserve a space."
      : "";
  return (
    <div className={"driver" + (b ? " booked" : "")}>
      <div className="driver-main">
        <h1 className="sr-only">{b ? "Your parking pass" : "Find a space"}</h1>
        {!b && <Sign s={s} place={s.source?.title || lots[lot]} />}
        <ParkingMap
          title={b ? "Where to go" : "Choose a space"}
          bays={s.bays}
          selected={sel}
          mine={b?.bay || undefined}
          pick={b ? undefined : pick}
          pickable={(x) => x.state === "free"}
          guide={s.fresh}
        />
      </div>
      <aside className="driver-side">
        {b ? (
          <PassCard s={s} pass={b} act={act} code={code}>
            {target && s.fresh && !b.checked && (
              <p className="way">
                <Navigation aria-hidden="true" />
                {directions(target, simulated)}
              </p>
            )}
          </PassCard>
        ) : (
          <section className="card dock" aria-live="off">
            <div className="dock-info">
              <strong className={sel ? "bayid" : "none"}>
                {sel || (s.fresh ? "Full" : "Offline")}
              </strong>
              <div>
                <span className="dock-title">
                  {!s.fresh
                    ? "Waiting for fresh data"
                    : !sel
                      ? "Every space is taken"
                      : sel === picked
                        ? "Your selection"
                        : sel === s.free[0]
                          ? "Nearest available"
                          : `Nearest in row ${wish}`}
                </span>
                <small>
                  {!s.fresh
                    ? "Reservations resume when the feed returns."
                    : target
                      ? directions(target, simulated)
                      : "This page updates when a space opens."}
                </small>
              </div>
            </div>
            {code && (
              <p className="notice info">
                Entrance QR scanned. Reserve a space, then confirm.
              </p>
            )}
            {barred && !s.config.accepting ? (
              <p className="notice">{barred}</p>
            ) : barred ? (
              <a className="btn btn-lg btn-block" href="#account">
                Sign in to reserve
              </a>
            ) : (
              <Button
                className="btn-lg btn-block"
                disabled={!sel || !s.fresh}
                onClick={async () => {
                  if (!(await act("reserve", sel))) return;
                  window.scrollTo({ top: 0 });
                  // The pass itself is the confirmation, so read that out.
                  document
                    .querySelector<HTMLElement>(".ticket")
                    ?.focus({ preventScroll: true });
                }}
              >
                Reserve {sel ? `${sel} for ${s.minutes} min` : "a space"}
              </Button>
            )}
            <small className="dock-note">
              {s.profile
                ? `Signed in as ${s.profile.name}.`
                : s.config.guests
                  ? "No account needed."
                  : "An account is required."}
            </small>
          </section>
        )}
        <Forecast s={s} />
      </aside>
    </div>
  );
}

function Passes({ s }: { s: Snapshot }) {
  const past = s.history.filter((h) => h.id !== s.booking?.id);
  return (
    <div className="narrow stack loose">
      <div>
        <h1>My passes</h1>
        <p className="lede">
          {s.profile
            ? `Reservations made by ${s.profile.name} in this lot.`
            : "Reservations made in this browser. Sign in to keep them on every device."}
        </p>
      </div>
      {s.booking && (
        <a className="active-pass" href="#">
          <strong className="bayid">{s.booking.bay || "Queue"}</strong>
          <span>
            <b>Active pass</b>
            <small>
              {s.booking.checked
                ? "Checked in"
                : `Ends in ${countdown(s.booking.expires - s.now)}`}
            </small>
          </span>
          <ArrowRight aria-hidden="true" />
        </a>
      )}
      <section className="card">
        <h2>Earlier reservations</h2>
        {!past.length ? (
          <EmptyState icon={History} title="No earlier reservations">
            <p>Passes you finish or cancel are listed here.</p>
            {!s.booking && (
              <a className="btn" href="#">
                <CarFront /> Find a space
              </a>
            )}
          </EmptyState>
        ) : (
          <ul className="history">
            {past.map((h) => (
              <li key={h.id}>
                <strong className="bayid">{h.bay || "Queue"}</strong>
                <span>
                  {day(h.created)}
                  <small>Pass #{h.id}</small>
                </span>
                <StatusBadge state={h.state} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const ending: Record<string, string> = {
  expired: "Your reservation expired and the space was released.",
  completed: "Parking session finished. Drive safely.",
  cancelled: "Your reservation has ended.",
};

export default function Driver({
  s,
  page,
  code,
  act,
  attempt,
}: {
  s: Snapshot;
  page: string;
  code: string;
  act: Action;
  attempt: Attempt;
}) {
  // Say what happened when a pass ends without the driver touching the page.
  const last = useRef<number>(undefined);
  useEffect(() => {
    const id = s.booking?.id;
    if (last.current && !id && !s.lost) {
      const state = s.history.find((h) => h.id === last.current)?.state;
      if (state && ending[state]) toast(ending[state], state === "expired" && "warn");
    }
    if (!s.lost) last.current = id;
  }, [s.booking?.id, s.history, s.lost]);

  return (
    <main className="page has-tabs">
      <LostNotice s={s} />
      {page === "passes" ? (
        <Passes s={s} />
      ) : page === "account" ? (
        <div className="narrow stack loose">
          <h1>{accountTitle(s)}</h1>
          <section className="card">
            <Account
              key={s.profile?.email}
              s={s}
              attempt={attempt}
              done={() => (location.hash = "")}
            />
          </section>
        </div>
      ) : (
        <Parking s={s} act={act} code={code} />
      )}
      <nav className="tabbar" aria-label="Driver">
        <DriverTabs page={page} s={s} signIn />
      </nav>
    </main>
  );
}
