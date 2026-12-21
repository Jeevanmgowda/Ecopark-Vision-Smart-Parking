import { useState, useEffect } from "react";
import {
  Database,
  KeyRound,
  SlidersHorizontal,
  UsersRound,
  BellRing,
  LockKeyhole,
  Archive,
  Monitor,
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

async function request(path: string, body?: object) {
  const res = await fetch("/local/" + path, {
    method: body ? "POST" : "GET",
    headers: { "X-Eco": "1", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok)
    throw Error(
      typeof data.detail === "string"
        ? data.detail
        : "Review all required fields and limits.",
    );
  return data;
}
export function Password({
  mode,
  email,
}: {
  mode: "reset" | "change" | "issue";
  email?: string;
}) {
  const [msg, set] = useState("");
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
            set("The new passwords do not match.");
            return;
          }
          set("");
          code("");
          lock(true);
          try {
            const r = await request("security", {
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
            set((e as Error).message);
          } finally {
            lock(false);
          }
        }}
      >
        {mode === "reset" ? (
          <>
            <p>
              {import.meta.env.VITE_ECOPARK_HOSTED === "1"
                ? "Administrators use their saved recovery key. Drivers and attendants can request a 10-minute code from an administrator."
                : "Ask your administrator for a one-time code. It expires in 10 minutes."}
            </p>
            <label>
              Email or admin username
              <input
                required
                type="text"
                name="email"
                autoComplete="username"
              />
            </label>
            <label>
              Recovery code
              <input required name="code" autoComplete="one-time-code" />
            </label>
          </>
        ) : (
          <label>
            {issue ? "Confirm your admin password" : "Current password"}
            <input
              required
              type="password"
              autoComplete="current-password"
              name="current"
            />
          </label>
        )}
        {!issue && (
          <>
            <label>
              New password
              <input
                required
                type="password"
                autoComplete="new-password"
                placeholder="At least 10 characters"
                minLength={10}
                maxLength={128}
                name="password"
              />
            </label>
            <label>
              Confirm new password
              <input
                required
                type="password"
                autoComplete="new-password"
                name="repeat"
                minLength={10}
                maxLength={128}
              />
            </label>
          </>
        )}
        <button disabled={busy}>
          <KeyRound />
          {issue
            ? "Generate one-time code"
            : mode === "change"
              ? "Change password"
              : "Reset password"}
        </button>
      </form>
      {token && (
        <div className="notice">
          Give this code privately to {email}. Expires in 10 minutes.
          <p>
            <code>{token}</code>
          </p>
        </div>
      )}
      {mode === "change" && (
        <button
          className="soft"
          onClick={async () => {
            try {
              set((await request("security", { action: "sessions" })).message);
            } catch (e) {
              set((e as Error).message);
            }
          }}
        >
          Sign out other devices
        </button>
      )}
      {mode === "reset" && import.meta.env.VITE_ECOPARK_HOSTED !== "1" && (
        <small>
          Forgot the administrator password? On the host laptop, run
          Reset-Admin.cmd for offline mode or Reset-Postgres-Admin.cmd for
          PostgreSQL.
        </small>
      )}
      {msg && (
        <p role="status" className="notice">
          {msg}
        </p>
      )}
    </div>
  );
}

function AdminCodes({ invite = false }: { invite?: boolean }) {
  const [msg, set] = useState(""),
    [busy, lock] = useState(false);
  return (
    <form
      className="panel stack"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget,
          fields = Object.fromEntries(new FormData(form));
        lock(true);
        set("");
        try {
          const r = await request("security", {
            action: invite ? "invite" : "backup",
            ...fields,
          });
          set(r.code);
          form.reset();
        } catch (e) {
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
        <label>
          New administrator email
          <input type="email" required name="email" maxLength={120} />
        </label>
      )}
      <label>
        Confirm your password
        <input
          type="password"
          required
          name="current"
          autoComplete="current-password"
        />
      </label>
      <button disabled={busy}>
        {invite ? "Generate invitation" : "Generate recovery key"}
      </button>
      {msg && (
        <p
          className="notice"
          style={{ overflowWrap: "anywhere" }}
          role="status"
        >
          {msg}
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
      show(await request("database"));
    } catch (e) {
      set((e as Error).message);
      show(undefined);
    }
  }
  useEffect(() => {
    let active = true;
    request("database").then(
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
    <section className="panel stack">
      <div className="between">
        <h2>
          <Database />
          Database
        </h2>
        <button className="soft" onClick={check}>
          Check connection
        </button>
      </div>
      {db && (
        <>
          <div className="notice">
            {db.engine} ·{" "}
            {db.integrity === "ok"
              ? db.engine === "SQLite"
                ? "Connected · Integrity check passed"
                : "Connected · Query succeeded"
              : db.integrity}{" "}
            · {new Date(db.checked * 1000).toLocaleTimeString()}
          </div>
          <div className="tiles">
            {[
              ["Accounts", db.accounts],
              ["Passes", db.bookings],
              ["Readings", db.samples],
            ].map(([k, n]) => (
              <div key={k}>
                <small>{k}</small>
                <h2>{n}</h2>
              </div>
            ))}
          </div>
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
            Local mode stores accounts, settings, reservations and readings in
            data/local.sqlite. Cloud sync is off.
          </p>
          <h3>Local backup</h3>
          <p>
            Save a verified copy on the laptop. Sessions and recovery codes are
            excluded. Keep the file private.
          </p>
          <button
            onClick={async () => {
              try {
                set("Saved " + (await request("backup", {})).file);
              } catch (e) {
                set((e as Error).message);
              }
            }}
          >
            <Archive />
            Create backup
          </button>
        </>
      )}
      {msg && <p role="status">{msg}</p>}
    </section>
  );
}

export function Appearance() {
  const [reduce, set] = useState(localStorage.getItem("motion") === "reduced");
  return (
    <label className="row">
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

export function Settings({
  config,
  minutes,
  staff,
  role,
}: {
  config: Config;
  minutes: number;
  staff: { email: string; role: string; name: string }[];
  role: (v: string, email: string) => void;
}) {
  const [page, tab] = useState("General");
  const [target, select] = useState("");
  const [msg, set] = useState("");
  const sections = [
    "General",
    "Reservations",
    "Alerts & camera",
    "Team",
    "Security",
    "Database",
  ];
  const icons = [
    Monitor,
    SlidersHorizontal,
    BellRing,
    UsersRound,
    LockKeyhole,
    Database,
  ];
  const change = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const patch = Object.fromEntries(fd);
    const payload = { ...config, minutes, ...patch };
    if (page === "Reservations") {
      payload.guests = fd.has("guests");
      payload.accepting = fd.has("accepting");
    }
    try {
      await request("settings", payload);
      set("Changes saved.");
    } catch (e) {
      set((e as Error).message);
    }
  };
  return (
    <div className="stack settings">
      <div className="tabs">
        {sections.map((x, i) => {
          const Icon = icons[i];
          return (
            <button
              key={x}
              className={x === page ? "" : "soft"}
              onClick={() => {
                tab(x);
                select("");
                set("");
              }}
            >
              <Icon />
              {x}
            </button>
          );
        })}
      </div>
      {page === "Database" ? (
        <Storage />
      ) : page === "Security" ? (
        <section className="panel stack">
          <h2>Administrator security</h2>
          <Password mode="change" />
          {import.meta.env.VITE_ECOPARK_HOSTED === "1" && <AdminCodes />}
        </section>
      ) : page === "Team" ? (
        <section className="panel stack">
          {import.meta.env.VITE_ECOPARK_HOSTED === "1" && <AdminCodes invite />}
          <h2>Team access and password recovery</h2>
          <p>
            Promote registered drivers to attendants. Verify the account holder
            before issuing a recovery code.
          </p>
          {!staff.length && (
            <p>
              No driver accounts yet. Create a driver account in a separate
              browser profile.
            </p>
          )}
          {staff.map((p) => (
            <div key={p.email} className="stack item">
              <div className="between">
                <div>
                  <strong>
                    {p.name} · {p.role}
                  </strong>
                  <p>{p.email}</p>
                </div>
                <div className="row wrap">
                  <button
                    className="soft"
                    onClick={() => {
                      if (confirm("Change access for " + p.email + "?"))
                        role(p.role === "staff" ? "driver" : "staff", p.email);
                    }}
                  >
                    {p.role === "staff" ? "Remove staff role" : "Make staff"}
                  </button>
                  <button
                    className="soft"
                    onClick={() => select(p.email === target ? "" : p.email)}
                  >
                    Reset password
                  </button>
                </div>
              </div>
              {target === p.email && <Password mode="issue" email={target} />}
            </div>
          ))}
        </section>
      ) : (
        <form className="panel stack" onSubmit={change} key={page}>
          <h2>{page}</h2>
          {page === "General" && (
            <>
              <label>
                Parking facility name
                <input
                  name="name"
                  required
                  maxLength={60}
                  defaultValue={config.name}
                />
              </label>
              <p>
                The name appears on the dashboard selector and gate display.
              </p>
              <Appearance />
            </>
          )}
          {page === "Reservations" && (
            <>
              <label>
                Standard hold in minutes
                <input
                  required
                  type="number"
                  name="minutes"
                  defaultValue={minutes}
                  min={1}
                  max={120}
                />
              </label>
              <label>
                Demo hold in minutes
                <input
                  required
                  type="number"
                  name="demoMinutes"
                  defaultValue={config.demoMinutes}
                  min={1}
                  max={30}
                />
              </label>
              <label>
                Entrance code lifetime in seconds
                <input
                  required
                  type="number"
                  name="rotation"
                  defaultValue={config.rotation}
                  min={15}
                  max={180}
                />
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  name="accepting"
                  defaultChecked={config.accepting}
                />
                Accept new reservations
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  name="guests"
                  defaultChecked={config.guests}
                />
                Allow guests to reserve
              </label>
              <small>Existing passes keep their original deadlines.</small>
            </>
          )}
          {page === "Alerts & camera" && (
            <>
              <label>
                Low availability warning at this many spaces
                <input
                  required
                  type="number"
                  name="lowSpaces"
                  defaultValue={config.lowSpaces}
                  min={0}
                  max={300}
                />
              </label>
              <label>
                Flag an unoccupied check-in after this many minutes
                <input
                  required
                  type="number"
                  name="noShow"
                  defaultValue={config.noShow}
                  min={1}
                  max={60}
                />
              </label>
              <label>
                Pause directions after this many seconds without a camera update
                <input
                  required
                  type="number"
                  name="staleSeconds"
                  defaultValue={config.staleSeconds}
                  min={2}
                  max={30}
                />
              </label>
            </>
          )}
          <button>Save changes</button>
          {msg && <p role="status">{msg}</p>}
        </form>
      )}
    </div>
  );
}
