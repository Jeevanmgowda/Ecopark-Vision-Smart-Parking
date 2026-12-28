import type { ReactNode } from "react";
import { UserRound, WifiOff } from "lucide-react";
import { Brand } from "../ui/Logo";
import { ThemeToggle } from "../ui/ThemeSwitcher";
import { admin, clock, hosted, link, lot, lots, route } from "./api";
import type { Snapshot } from "./types";

export function LotPicker() {
  if (hosted) return null;
  return (
    <select
      className="select lot-picker"
      aria-label="Parking lot"
      value={lot}
      onChange={(e) =>
        location.assign(
          route + "?lot=" + e.target.value + (admin ? location.hash : ""),
        )
      }
    >
      {Object.entries(lots).map(([k, v]) => (
        <option key={k} value={k}>
          {v}
        </option>
      ))}
    </select>
  );
}

/** Where the numbers come from and whether they are current. */
export function Connection({ s }: { s: Snapshot }) {
  const kind = s.source
    ? "Recording"
    : lot === "demo"
      ? "Simulation"
      : lot === "replay"
        ? "Recording"
        : "Live camera";
  if (s.lost)
    return (
      <span className="conn lost">
        <WifiOff aria-hidden="true" />
        Reconnecting
      </span>
    );
  return (
    <span
      className={"conn" + (s.fresh ? "" : " stale")}
      title={s.fresh ? "Data is current" : "No fresh camera data"}
    >
      <i aria-hidden="true" />
      {s.fresh ? kind : "No fresh data"}
      <time>{clock(s.now)}</time>
    </span>
  );
}

export function LostNotice({ s }: { s: Snapshot }) {
  return s.lost ? (
    <div className="notice bad" role="alert">
      <WifiOff aria-hidden="true" />
      <span className="grow">
        Connection lost. Trying again. Availability and directions are paused
        until the service answers.
      </span>
    </div>
  ) : null;
}

export function TopBar({
  s,
  children,
  openAccount,
  lead,
}: {
  s?: Snapshot;
  children?: ReactNode;
  openAccount?: () => void;
  lead?: ReactNode;
}) {
  return (
    <header className="topbar">
      <div className="topbar-in">
        {lead ?? <Brand href={link("/")} />}
        {children}
        <div className="topbar-end">
          {s && <Connection s={s} />}
          {s && <LotPicker />}
          <ThemeToggle />
          {s && openAccount && (
            <button
              type="button"
              className="btn btn-ghost account-btn"
              aria-label={s.profile ? `Account: ${s.profile.name}` : "Sign in"}
              onClick={openAccount}
            >
              <UserRound aria-hidden="true" />
              <span>{s.profile?.name || "Sign in"}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
