import { useState, useEffect } from "react";
import { Metric, Metrics, SecretInput } from "../ui/Bits";
import { Button } from "../ui/Button";
import { ThemeSwitcher } from "../ui/ThemeSwitcher";
import { ask, toast } from "../ui/messages";
import { api } from "./api";
import Health from "./Health";
import TwoStep from "./TwoStep";
import {
  Database,
  KeyRound,
  SlidersHorizontal,
  UsersRound,
  BellRing,
  LockKeyhole,
  Activity,
  Archive,
  Monitor,
  Palette,
} from "lucide-react";

export type Config = {
  name: string;
  demoMinutes: number;
  rotation: number;
  guests: boolean;
  accepting: boolean;
  lowSpaces: number;
  staleSeconds: number;
  noShow: number;
};
type DbInfo = {
  engine: string;
  integrity: string;
  accounts: number;
  bookings: number;
  samples: number;
  checked: number;
};

export function Password({
  mode,
  email,
}: {
  mode: "reset" | "change" | "issue";
  email?: string;
}) {
  const [msg, set] = useState("");
  const [bad, fail] = useState(false);
  const [token, code] = useState("");
  const [busy, lock] = useState(false);
  const issue = mode === "issue";
  return (
    <div className="stack">
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget,
            fields = Object.fromEntries(new FormData(form));
          if (!issue && fields.password !== fields.repeat) {
            fail(true);
            set("The new passwords do not match.");
            return;
          }
          fail(false);
          set("");
          code("");
          lock(true);
          try {
            const r = await api("security", {
              action: mode,
              email: email || fields.email,
              current: fields.current,
              password: fields.password,
              code: fields.code,
            });
            if (r.code) code(r.code);
            else set(r.message);
            form.reset();
          } catch (e) {
            fail(true);
            set((e as Error).message);
          } finally {
            lock(false);
          }
        }}
      >
        {mode === "reset" ? (
          <>
            <p>
              {location.protocol === "https:"
                ? "Administrators use their saved recovery key. Drivers and attendants can request a 10-minute code from an administrator."
                : "Ask your administrator for a one-time code. It expires in 10 minutes."}
            </p>
            <label className="field">
              Email or admin username
              <input
                className="input"
                required
                type="text"
                name="email"
                autoComplete="username"
              />
            </label>
            <label className="field">
              Recovery code
              <input className="input" required name="code" autoComplete="one-time-code" />
            </label>
          </>
        ) : (
          <label className="field">
            {issue ? "Confirm your admin password" : "Current password"}
            <SecretInput
              required
              autoComplete="current-password"
              name="current"
            />
          </label>
        )}
        {!issue && (
          <>
            <label className="field">
              New password
              <SecretInput
                required
                autoComplete="new-password"
                                minLength={10}
                maxLength={128}
                name="password"
              />
              <small>At least 10 characters.</small>
            </label>
            <label className="field">
              Confirm new password
              <SecretInput
                required
                autoComplete="new-password"
                name="repeat"
                minLength={10}
                maxLength={128}
              />
            </label>
          </>
        )}
        <Button type="submit" busy={busy}>
          <KeyRound />
          {issue
            ? "Generate one-time code"
            : mode === "change"
              ? "Change password"
              : "Reset password"}
        </Button>
      </form>
      {token && (
        <div className="notice good" role="status">
          <span>
            Give this code privately to {email}. It expires in 10 minutes.
          </span>
          <code className="token">{token}</code>
        </div>
      )}
      {mode === "change" && (
        <Button
          variant="ghost"
          onClick={async () => {
            try {
              set((await api("security", { action: "sessions" })).message);
              fail(false);
            } catch (e) {
              fail(true);
              set((e as Error).message);
            }
          }}
        >
          Sign out other devices
        </Button>
      )}
      {mode === "reset" && location.protocol !== "https:" && (
        <small>
          Forgot the administrator password? On the host laptop, run
          Reset-Admin.cmd for offline mode or Reset-Postgres-Admin.cmd for
          PostgreSQL.
        </small>
      )}
      {msg && (
        <p
          role={bad ? "alert" : "status"}
          className={"notice " + (bad ? "bad" : "good")}
        >
          {msg}
        </p>
      )}
    </div>
  );
}

function AdminCodes({ invite = false }: { invite?: boolean }) {
  const [msg, set] = useState(""),
    [bad, fail] = useState(false),
    [busy, lock] = useState(false);
  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget,
          fields = Object.fromEntries(new FormData(form));
        lock(true);
        set("");
        try {
          const r = await api("security", {
            action: invite ? "invite" : "backup",
            ...fields,
          });
          fail(false);
          set(r.code);
          form.reset();
        } catch (e) {
          fail(true);
          set((e as Error).message);
        } finally {
          lock(false);
        }
      }}
    >
      <h2>
        {invite ? "Invite an administrator" : "Administrator recovery key"}
      </h2>
      <p>
        {invite
          ? "Use a new email address. Share the invitation privately. It gives full administrator access and expires in 30 minutes."
          : "Save your one-time key somewhere private. A new key or password change invalidates the old key. Use Forgot password with your username or email."}
      </p>
      {invite && (
        <label className="field">
          New administrator email
          <input className="input" type="email" required name="email" maxLength={120} />
        </label>
      )}
      <label className="field">
        Confirm your password
        <SecretInput
          required
          name="current"
          autoComplete="current-password"
        />
      </label>
      <Button type="submit" busy={busy}>
        {invite ? "Generate invitation" : "Generate recovery key"}
      </Button>
      {msg && (
        <p
          className={"notice " + (bad ? "bad" : "good")}
          role={bad ? "alert" : "status"}
        >
          {bad ? msg : <code className="token">{msg}</code>}
        </p>
      )}
    </form>
  );
}
function Storage() {
  const [db, show] = useState<DbInfo>();
  const [msg, set] = useState("");
  async function check() {
    try {
      show(await api("database"));
      set("");
    } catch (e) {
      set((e as Error).message);
      show(undefined);
    }
  }
  useEffect(() => {
    let active = true;
    api("database").then(
      (data) => {
        if (active) show(data);
      },
      (error) => {
        if (active) set(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  return (
    <section className="card stack">
      <div className="section-head">
        <h2>Database</h2>
        <Button variant="ghost" onClick={check}>
          Check connection
        </Button>
      </div>
      {db && (
        <>
          <p className={"notice " + (db.integrity === "ok" ? "good" : "bad")}>
            {db.engine}:{" "}
            {db.integrity === "ok"
              ? db.engine === "SQLite"
                ? "connected, integrity check passed"
                : "connected, query succeeded"
              : db.integrity}{" "}
            at {new Date(db.checked * 1000).toLocaleTimeString()}
          </p>
          <Metrics>
            <Metric label="Accounts" value={db.accounts} />
            <Metric label="Passes" value={db.bookings} />
            <Metric label="Readings" value={db.samples} />
          </Metrics>
        </>
      )}
      {db && db.engine !== "SQLite" && (
        <p>
          All dashboards use this PostgreSQL database. Offline demo data stays
          separate. Manage backups with your database provider.
        </p>
      )}
      {db?.engine === "SQLite" && (
        <>
          <p>
            Local mode stores accounts, settings, reservations and readings in{" "}
            <code>data/local.sqlite</code>. Cloud sync is off.
          </p>
          <h3>Local backup</h3>
          <p>
            Save a verified copy on the laptop. Sessions and recovery codes are
            left out. Keep the file private.
          </p>
          <div>
            <Button
              onClick={async () => {
                try {
                  toast("Saved " + (await api("backup", {})).file);
                } catch (e) {
                  toast((e as Error).message, true);
                }
              }}
            >
              <Archive /> Create backup
            </Button>
          </div>
        </>
      )}
      {msg && (
        <p className="notice bad" role="alert">
          {msg}
        </p>
      )}
    </section>
  );
}

export function Appearance() {
  const [reduce, set] = useState(localStorage.getItem("motion") === "reduced");
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={reduce}
        onChange={(e) => {
          set(e.target.checked);
          localStorage.setItem(
            "motion",
            e.target.checked ? "reduced" : "normal",
          );
          document.documentElement.classList.toggle("reduce", e.target.checked);
        }}
      />
      Reduce motion on this device
    </label>
  );
}

const sections = [
  ["General", Monitor],
  ["Reservations", SlidersHorizontal],
  ["Alerts & camera", BellRing],
  ["Team", UsersRound],
  ["Security", LockKeyhole],
  ["Database", Database],
  ["System health", Activity],
  ["Appearance", Palette],
] as const;

function NumberField({
  name,
  label,
  note,
  unit,
  ...rest
}: {
  name: string;
  label: string;
  note?: string;
  unit: string;
  defaultValue: number;
  min: number;
  max: number;
}) {
  return (
    <label className="field">
      {label}
      <span className="unit">
        <input
          className="input"
          type="number"
          inputMode="numeric"
          required
          name={name}
          {...rest}
        />
        {unit}
      </span>
      {note && <small>{note}</small>}
    </label>
  );
}

function Team({
  staff,
  role,
}: {
  staff: { email: string; role: string; name: string }[];
  role: (v: string, email: string) => unknown;
}) {
  const [target, select] = useState("");
  return (
    <>
      <section className="card stack">
        <h2>Team access</h2>
        <p className="lede">
          Make a registered driver an attendant, or issue a one-time password
          code. Check who you are talking to before you share a code.
        </p>
        {!staff.length && (
          <p className="muted">
            No driver accounts yet. Ask your team to create one on the driver
            page first.
          </p>
        )}
        <ul className="people">
          {staff.map((p) => (
            <li key={p.email} className="stack">
              <div className="between">
                <div className="person">
                  <span className="avatar" aria-hidden="true">
                    {p.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div>
                    <strong>{p.name}</strong>
                    <small>
                      {p.email}, {p.role === "staff" ? "attendant" : "driver"}
                    </small>
                  </div>
                </div>
                <div className="row wrap">
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      const off = p.role === "staff";
                      if (
                        await ask({
                          title: off
                            ? "Remove attendant access?"
                            : "Make this person an attendant?",
                          body: `${p.email} is signed out and gets the new access at the next sign-in.`,
                          action: off ? "Remove access" : "Make attendant",
                          danger: off,
                        })
                      )
                        await role(off ? "driver" : "staff", p.email);
                    }}
                  >
                    {p.role === "staff" ? "Remove access" : "Make attendant"}
                  </Button>
                  <Button
                    variant="ghost"
                    aria-expanded={target === p.email}
                    onClick={() => select(p.email === target ? "" : p.email)}
                  >
                    Reset password
                  </Button>
                </div>
              </div>
              {target === p.email && <Password mode="issue" email={target} />}
            </li>
          ))}
        </ul>
      </section>
      <AdminCodes invite />
    </>
  );
}

export function Settings({
  config,
  minutes,
  staff,
  role,
  factor,
}: {
  config: Config;
  minutes: number;
  staff: { email: string; role: string; name: string }[];
  role: (v: string, email: string) => unknown;
  /** Whether two-step sign-in is on, or undefined where it is not offered. */
  factor?: boolean;
}) {
  const [page, tab] = useState<string>("General");
  const [form, again] = useState(0);
  // After an undo, `config` is still the undone version until the next refresh.
  const [restored, restore] = useState<Config & { minutes: number }>();
  const shown = restored ?? { ...config, minutes };
  const [msg, set] = useState("");
  const [busy, lock] = useState(false);
  const change = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const patch = Object.fromEntries(fd);
    const payload = { ...config, minutes, ...patch };
    if (page === "Reservations") {
      payload.guests = fd.has("guests");
      payload.accepting = fd.has("accepting");
    }
    set("");
    lock(true);
    try {
      await api("settings", payload);
      restore(undefined);
      const before = { ...config, minutes };
      toast("Changes saved.", false, async () => {
        try {
          await api("settings", before);
          restore(before);
          again((n) => n + 1);
          toast("The previous settings are back.");
        } catch (e) {
          toast((e as Error).message, true);
        }
      });
    } catch (e) {
      set((e as Error).message);
    } finally {
      lock(false);
    }
  };
  return (
    <div className="settings">
      <nav className="tabs" aria-label="Settings sections">
        {sections.map(([x, Icon]) => (
          <button
            key={x}
            type="button"
            aria-current={x === page ? "true" : undefined}
            onClick={() => {
              tab(x);
              restore(undefined);
              set("");
            }}
          >
            <Icon aria-hidden="true" />
            {x}
          </button>
        ))}
      </nav>
      <div className="stack">
        {page === "Database" ? (
          <Storage />
        ) : page === "System health" ? (
          <Health />
        ) : page === "Appearance" ? (
          <section className="card stack">
            <h2>Appearance</h2>
            <p className="muted">These choices apply to this browser only.</p>
            <ThemeSwitcher />
            <Appearance />
          </section>
        ) : page === "Security" ? (
          <>
            <section className="card stack">
              <h2>Change your password</h2>
              <Password mode="change" />
            </section>
            {factor !== undefined && (
              <section className="card stack">
                <h2>Two-step sign-in</h2>
                <TwoStep on={factor} admin />
              </section>
            )}
            <AdminCodes />
          </>
        ) : page === "Team" ? (
          <Team staff={staff} role={role} />
        ) : (
          <form className="card stack" onSubmit={change} key={page + form}>
            <h2>{page}</h2>
            {page === "General" && (
              <label className="field">
                Parking facility name
                <input
                  className="input"
                  name="name"
                  required
                  maxLength={60}
                  defaultValue={shown.name}
                />
                <small>Shown on the home page and the entrance display.</small>
              </label>
            )}
            {page === "Reservations" && (
              <>
                <div>
                  <label className="check">
                    <input
                      type="checkbox"
                      name="accepting"
                      defaultChecked={shown.accepting}
                    />
                    Accept new reservations
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      name="guests"
                      defaultChecked={shown.guests}
                    />
                    Let guests reserve without an account
                  </label>
                </div>
                <NumberField
                  name="minutes"
                  label="Hold time"
                  unit="minutes"
                  defaultValue={shown.minutes}
                  min={1}
                  max={120}
                  note="How long a space stays reserved before check-in."
                />
                <NumberField
                  name="demoMinutes"
                  label="Hold time in the demo lot"
                  unit="minutes"
                  defaultValue={shown.demoMinutes}
                  min={1}
                  max={30}
                />
                <NumberField
                  name="rotation"
                  label="Entrance code lifetime"
                  unit="seconds"
                  defaultValue={shown.rotation}
                  min={15}
                  max={180}
                  note="Existing passes keep their original deadlines."
                />
              </>
            )}
            {page === "Alerts & camera" && (
              <>
                <NumberField
                  name="lowSpaces"
                  label="Warn when this few spaces are left"
                  unit="spaces"
                  defaultValue={shown.lowSpaces}
                  min={0}
                  max={300}
                />
                <NumberField
                  name="noShow"
                  label="Flag a check-in that has not parked after"
                  unit="minutes"
                  defaultValue={shown.noShow}
                  min={1}
                  max={60}
                />
                <NumberField
                  name="staleSeconds"
                  label="Pause directions without a camera update after"
                  unit="seconds"
                  defaultValue={shown.staleSeconds}
                  min={2}
                  max={30}
                />
              </>
            )}
            {msg && (
              <p className="notice bad" role="alert">
                {msg}
              </p>
            )}
            <div>
              <Button type="submit" busy={busy}>
                Save changes
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
