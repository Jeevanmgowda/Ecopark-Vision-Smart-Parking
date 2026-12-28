import { useState, type ComponentProps, type ReactNode } from "react";
import {
  Ban,
  CalendarClock,
  Car,
  Check,
  CircleCheckBig,
  CircleHelp,
  Clock3,
  Eye,
  EyeOff,
  Flag,
  RefreshCw,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";

/* One vocabulary for bays and passes, so a state reads the same everywhere. */
const states: Record<string, [string, string, LucideIcon]> = {
  free: ["Available", "free", Check],
  occupied: ["Occupied", "occupied", Car],
  held: ["Reserved", "held", Clock3],
  moving: ["Changing", "held", RefreshCw],
  uncertain: ["Uncertain", "held", CircleHelp],
  review: ["Not set up yet", "", CircleHelp],
  blocked: ["Restricted", "", Ban],
  offline: ["No data", "", CircleHelp],
  waiting: ["Waiting", "held", CalendarClock],
  offer: ["Space offered", "info", Flag],
  conflict: ["Bay taken", "occupied", TriangleAlert],
  checked: ["Checked in", "info", CircleCheckBig],
  parked: ["Parked", "free", Car],
  completed: ["Completed", "", Check],
  expired: ["Expired", "", Clock3],
  cancelled: ["Cancelled", "", X],
};
// eslint-disable-next-line react/only-export-components
export const stateName = (s: string) => states[s]?.[0] ?? s;

export function StatusBadge({ state }: { state: string }) {
  const [name, tone, Icon] = states[state] ?? [state, "", CircleHelp];
  return (
    <span className={"badge " + tone}>
      <Icon aria-hidden="true" />
      {name}
    </span>
  );
}

export function Metrics({ six, children }: { six?: boolean; children: ReactNode }) {
  return <dl className={"metrics" + (six ? " six" : "")}>{children}</dl>;
}
export function Metric({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: string;
}) {
  return (
    <div className="metric">
      <dt>
        {tone && <i className={"key " + tone} />}
        {label}
      </dt>
      <dd>{value}</dd>
      {note && <dd className="note">{note}</dd>}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <Icon aria-hidden="true" />
      <h3>{title}</h3>
      {children}
    </div>
  );
}

export function Skeleton({ height }: { height: number | string }) {
  return <div className="skeleton" style={{ height }} />;
}

export function Occupancy({
  occupied,
  held = 0,
  total,
}: {
  occupied: number;
  held?: number;
  total: number;
}) {
  const share = (n: number) => (total ? (100 * n) / total : 0) + "%";
  return (
    <div className="occupancy" aria-hidden="true">
      <i className="occupied" style={{ width: share(occupied) }} />
      {!!held && <i className="held" style={{ width: share(held) }} />}
    </div>
  );
}

export function SecretInput(props: ComponentProps<"input">) {
  const [shown, show] = useState(false);
  return (
    <span className="secret">
      <input {...props} className="input" type={shown ? "text" : "password"} />
      <button
        type="button"
        aria-label={shown ? "Hide characters" : "Show characters"}
        aria-pressed={shown}
        onClick={() => show(!shown)}
      >
        {shown ? <EyeOff /> : <Eye />}
      </button>
    </span>
  );
}

/** The six digits an authenticator app shows. */
export function CodeInput({ autoFocus }: { autoFocus?: boolean }) {
  return (
    <label className="field">
      6-digit code
      <input
        className="input"
        name="code"
        required
        autoFocus={autoFocus}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\s*\d{3}\s*\d{3}\s*"
        title="Six digits from your authenticator app"
        maxLength={9}
      />
    </label>
  );
}
