import { lazy, Suspense, useEffect, useState } from "react";
import {
  ArrowRight,
  Camera,
  ChartNoAxesCombined,
  Clapperboard,
  House,
  LayoutDashboard,
  Leaf,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Ticket,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { Metric, Metrics, Occupancy, Skeleton } from "../../ui/Bits";
import { Dialog } from "../../ui/Dialog";
import { Brand } from "../../ui/Logo";
import { toast } from "../../ui/messages";
import { hosted, link, lot, lots } from "../api";
import ParkingMap from "../ParkingMap";
import { Settings } from "../Preferences";
import { LostNotice, TopBar } from "../Shell";
import type { Action, Attempt, Snapshot } from "../types";
import Reports, { OccupancyHistory } from "./Reports";
import { Activity, Reservations, Verifier, flagged } from "./Reservations";

const Simulator = lazy(() => import("./Simulator"));
const CameraPage = lazy(() => import("./CameraPage"));
const Library = lazy(() => import("../Library"));
const Emissions = lazy(() => import("../Emissions"));

const groups: [string, [string, LucideIcon][]][] = [
  [
    "Monitor",
    [
      ["Overview", LayoutDashboard],
      ["Camera", Camera],
      ["Reservations", Ticket],
    ],
  ],
  [
    "Analyse",
    [
      ["Reports", ChartNoAxesCombined],
      ...(hosted ? [] : ([["Emissions", Leaf]] as [string, LucideIcon][])),
      ["Simulator", Clapperboard],
    ],
  ],
  ["Manage", [["Settings", Settings2]]],
];
const pages = groups.flatMap(([, items]) => items.map(([p]) => p));
const current = () => {
  const p = decodeURIComponent(location.hash.slice(1));
  return pages.includes(p) ? p : "Overview";
};

function Nav({
  page,
  s,
  go,
  account,
}: {
  page: string;
  s: Snapshot;
  go?: () => void;
  account?: () => void;
}) {
  const alerts = s.active.filter((p) => flagged(p, s)).length;
  return (
    <nav className="sidenav" aria-label="Administration">
      {groups.map(([title, items]) => (
        <div key={title}>
          <h2>{title}</h2>
          {items.map(([p, Icon]) => (
            <a
              key={p}
              href={"#" + p}
              title={p}
              aria-current={page === p ? "page" : undefined}
              onClick={go}
            >
              <Icon aria-hidden="true" />
              <span>{p}</span>
              {p === "Reservations" && !!alerts && (
                <b aria-label={alerts + " need attention"}>{alerts}</b>
              )}
            </a>
          ))}
        </div>
      ))}
      <div className="end">
        {account && (
          <button type="button" onClick={account}>
            <UserRound aria-hidden="true" />
            <span>{s.profile?.name || "Account"}</span>
          </button>
        )}
        <a href={link("/")} title="All dashboards">
          <House aria-hidden="true" />
          <span>All dashboards</span>
        </a>
      </div>
    </nav>
  );
}

function Distribution({ s }: { s: Snapshot }) {
  const total = s.bays.length;
  const count = (x: string) => s.bays.filter((b) => b.state === x).length;
  const held = count("held");
  // The strip above already has the available and occupied counts.
  const rows = (
    [
      ["held", "Reserved", held],
      ["", "Changing or restricted", total - s.used - held - s.free.length],
    ] as [string, string, number][]
  ).filter((r) => r[2] > 0);
  return (
    <section className="card stack">
      <h2>Right now</h2>
      {s.fresh && total ? (
        <>
          <p className="big num">
            {Math.round((100 * s.used) / total)}%<small> occupied</small>
          </p>
          <Occupancy occupied={s.used} held={held} total={total} />
          {!!rows.length && (
            <dl className="split-list">
              {rows.map(([tone, name, n]) => (
                <div key={name}>
                  <dt>
                    <i className={"key " + tone} />
                    {name}
                  </dt>
                  <dd className="num">{n}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      ) : (
        <p className="muted">
          {total
            ? "The last camera update is too old to trust. Check the source on the Camera page."
            : "No spaces are set up in this lot yet."}
        </p>
      )}
      <dl className="split-list facts">
        <div>
          <dt>Source</dt>
          <dd>{s.source?.title || s.feed?.source?.name || lots[lot]}</dd>
        </div>
        <div>
          <dt>Reservations</dt>
          <dd>{s.config.accepting ? "Open" : "Paused"}</dd>
        </div>
        <div>
          <dt>Guests</dt>
          <dd>{s.config.guests ? "Can reserve" : "Must sign in"}</dd>
        </div>
      </dl>
    </section>
  );
}

function Overview({ s, act }: { s: Snapshot; act: Action }) {
  const due = s.active.filter((p) => !p.checked).length;
  return (
    <div className="stack">
      <Metrics>
        <Metric
          label="Available"
          tone="free"
          value={s.fresh ? s.free.length : "–"}
          note={s.fresh && s.free[0] ? "Nearest is " + s.free[0] : undefined}
        />
        <Metric label="Occupied" tone="occupied" value={s.fresh ? s.used : "–"} />
        <Metric label="Capacity" value={s.bays.length} />
        <Metric
          label="Active passes"
          tone="held"
          value={s.active.length}
          note={s.active.length ? due + " still to arrive" : undefined}
        />
      </Metrics>
      <div className="split">
        <div className="stack">
          <ParkingMap
            title="Lot map"
            bays={s.bays}
            selected={s.fresh ? s.free[0] : undefined}
            pickable={() => false}
            guide={s.fresh}
          />
          <section className="card stack">
            <div className="section-head">
              <h2>Occupied spaces</h2>
              <a className="btn btn-plain" href="#Reports">
                Reports <ArrowRight />
              </a>
            </div>
            <OccupancyHistory s={s} />
          </section>
        </div>
        <div className="stack">
          <Distribution s={s} />
          <Activity s={s} limit={12} />
        </div>
      </div>
      <Reservations s={s} act={act} />
    </div>
  );
}

export default function Admin({
  s,
  act,
  attempt,
  openAccount,
}: {
  s: Snapshot;
  act: Action;
  attempt: Attempt;
  openAccount: () => void;
}) {
  const [page, tab] = useState(current);
  const [menu, open] = useState(false);
  const [slim, collapse] = useState(
    () => localStorage.getItem("sidebar") === "slim",
  );
  useEffect(() => {
    const update = () => {
      tab(current());
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const conflict = s.active.some((b) =>
    ["conflict", "waiting", "offer"].includes(b.state),
  );
  return (
    <div className={"admin" + (slim ? " slim" : "")}>
      <aside className="sidebar">
        <Brand href={link("/")} />
        <Nav page={page} s={s} />
        <button
          type="button"
          className="btn btn-plain collapse"
          aria-label={slim ? "Expand the sidebar" : "Collapse the sidebar"}
          title={slim ? "Expand" : "Collapse"}
          onClick={() => {
            localStorage.setItem("sidebar", slim ? "full" : "slim");
            collapse(!slim);
          }}
        >
          {slim ? <PanelLeftOpen /> : <PanelLeftClose />}
          <span>Collapse</span>
        </button>
      </aside>
      {menu && (
        <Dialog kind="drawer" title="Menu" close={() => open(false)}>
          <Nav
            page={page}
            s={s}
            go={() => open(false)}
            account={() => {
              open(false);
              openAccount();
            }}
          />
        </Dialog>
      )}
      <div className="workspace">
        <TopBar
          s={s}
          openAccount={openAccount}
          lead={
            <div className="page-title">
              <button
                type="button"
                className="btn btn-plain btn-icon burger"
                aria-label="Open the menu"
                onClick={() => open(true)}
              >
                <Menu />
              </button>
              <h1>{page}</h1>
            </div>
          }
        />
        <main className="page stack">
          <LostNotice s={s} />
          {s.source && page !== "Camera" && (
            <p className="notice info">
              Every dashboard is showing “{s.source.title}”
              {s.source.playing ? ", now replaying" : ""}.
            </p>
          )}
          {s.fresh && s.free.length <= s.config.lowSpaces && (
            <p className="notice">
              <TriangleAlert aria-hidden="true" />
              {s.free.length
                ? `Low availability: ${s.free.length} left.`
                : s.bays.some((b) => b.state === "review" || b.state === "uncertain")
                  ? "No confirmed free spaces. Some spaces are uncertain or need review."
                  : "The lot is full."}
            </p>
          )}
          {conflict && page !== "Reservations" && (
            <div className="notice bad">
              <TriangleAlert aria-hidden="true" />
              <span className="grow">A reservation needs attention.</span>
              <a className="btn btn-ghost" href="#Reservations">
                Review
              </a>
            </div>
          )}
          <Suspense fallback={<Skeleton height={360} />}>
            {page === "Overview" && <Overview s={s} act={act} />}
            {page === "Simulator" &&
              (!s.source && lot === "demo" ? (
                <Simulator act={act} />
              ) : (
                <section className="card empty-state">
                  <Clapperboard aria-hidden="true" />
                  <h2>The simulator is not driving this lot</h2>
                  <p>
                    {hosted
                      ? "A recording is shared with every dashboard. Restore the simulator on the Camera page."
                      : "Switch to the demo lot to control simulated traffic."}
                  </p>
                  <a
                    className="btn"
                    href={hosted ? "#Camera" : "/admin?lot=demo#Simulator"}
                  >
                    {hosted ? "Open Camera" : "Switch to the demo lot"}
                  </a>
                </section>
              ))}
            {page === "Camera" &&
              (hosted ? (
                <Library manage source={s.source} />
              ) : (
                <CameraPage s={s} act={act} />
              ))}
            {page === "Reservations" && (
              <div className="split">
                <Reservations s={s} act={act} />
                <div className="stack">
                  <Verifier s={s} attempt={attempt} />
                  <Activity s={s} />
                </div>
              </div>
            )}
            {page === "Reports" && <Reports s={s} />}
            {page === "Emissions" && <Emissions lot={lot} />}
            {page === "Settings" && (
              <Settings
                config={s.config}
                minutes={s.defaultMinutes}
                staff={s.staff}
                factor={s.profile?.factor || s.flags?.two_factor ? !!s.profile?.factor : undefined}
                role={async (v, email) => {
                  if (await act("staff", v, { email }))
                    toast("Access changed for " + email + ".");
                }}
              />
            )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
