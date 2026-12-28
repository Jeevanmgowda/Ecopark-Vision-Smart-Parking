import { useState } from "react";
import { ArrowLeft, KeyRound, LogOut } from "lucide-react";
import { CodeInput, SecretInput } from "../ui/Bits";
import { Button } from "../ui/Button";
import { ThemeSwitcher } from "../ui/ThemeSwitcher";
import { toast } from "../ui/messages";
import { admin, hosted, route } from "./api";
import { Appearance, Password } from "./Preferences";
import TwoStep from "./TwoStep";
import type { Attempt, Snapshot } from "./types";

const invite = route === "/admin";
const roles: Record<string, string> = {
  admin: "Administrator",
  staff: "Attendant",
  driver: "Driver",
};

// eslint-disable-next-line react/only-export-components
export const accountTitle = (s: Snapshot) => (s.profile ? "Your account" : "Sign in");

/** Sign in, register, recover a password, or edit the signed-in account. */
export default function Account({
  s,
  attempt,
  done,
}: {
  s: Snapshot;
  attempt: Attempt;
  done: () => void;
}) {
  const [signup, set] = useState(false);
  const [security, secure] = useState(false);
  const [err, fail] = useState("");
  const [busy, wait] = useState(false);
  const [second, need] = useState(false);
  const p = s.profile;

  if (security)
    return (
      <div className="stack">
        <div>
          <Button variant="plain" onClick={() => secure(false)}>
            <ArrowLeft /> Back
          </Button>
        </div>
        <h3>{p ? "Password and sessions" : "Reset your password"}</h3>
        <Password mode={p ? "change" : "reset"} />
        {p && (p.factor || s.flags?.two_factor) && (
          <>
            <h3>Two-step sign-in</h3>
            <TwoStep on={!!p.factor} admin={s.role === "admin"} />
          </>
        )}
      </div>
    );

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    fail("");
    wait(true);
    const r = await attempt(
      p ? "profile" : signup ? (invite ? "joinAdmin" : "register") : "login",
      "",
      fields,
    );
    wait(false);
    if (r.status === 428 && !second) return need(true);
    if (!r.ok) return fail(r.message);
    if (admin && !p && !signup) return location.reload();
    if (p) toast("Account saved.");
    done();
  }

  return (
    <div className="stack loose">
      <form className="stack" onSubmit={submit}>
        {p && (
          <div className="person">
            <span className="avatar" aria-hidden="true">
              {p.name.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <strong>{p.email}</strong>
              <small>{roles[s.role] || s.role}</small>
            </div>
          </div>
        )}
        {signup && (
          <h3>{invite ? "Create an administrator account" : "Create a driver account"}</h3>
        )}
        {(signup || p) && (
          <label className="field">
            Name
            <input
              className="input"
              name="name"
              autoComplete="name"
              maxLength={64}
              required
              defaultValue={p?.name}
            />
          </label>
        )}
        {!p ? (
          <>
            <label className="field">
              {signup ? "Email" : "Email or admin username"}
              <input
                className="input"
                name="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                type={signup ? "email" : "text"}
              />
            </label>
            {signup && invite && (
              <label className="field">
                Administrator invitation code
                <input
                  className="input"
                  required
                  name="code"
                  autoComplete="one-time-code"
                />
                <small>
                  Ask a signed-in administrator to generate a code for this
                  email in Settings, under Team.
                </small>
              </label>
            )}
            <label className="field">
              Password
              <SecretInput
                name="password"
                required
                minLength={signup && invite ? 10 : 8}
                autoComplete={signup ? "new-password" : "current-password"}
              />
              {signup && (
                <small>At least {invite ? 10 : 8} characters.</small>
              )}
            </label>
          </>
        ) : (
          <>
            <label className="field">
              Vehicle registration
              <input
                className="input"
                name="vehicle"
                defaultValue={p.vehicle}
                maxLength={32}
              />
            </label>
            <label className="field">
              Preferred row
              <select
                className="select"
                name="preference"
                defaultValue={p.preference}
              >
                {["Nearest", "A", "B", "C", "D"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          </>
        )}
        {second && !signup && !p && (
          <>
            <p className="notice" role="status">
              Password accepted. Enter the code from your authenticator app.
            </p>
            <CodeInput autoFocus />
          </>
        )}
        {err && (
          <p className="notice bad" role="alert">
            {err}
          </p>
        )}
        <Button type="submit" busy={busy}>
          {p ? "Save changes" : signup ? "Create account" : "Sign in"}
        </Button>
        {!p && (!admin || invite) && (invite || s.flags?.registration !== false) && (
          <Button
            variant="ghost"
            onClick={() => {
              fail("");
              need(false);
              set(!signup);
            }}
          >
            {signup
              ? "Sign in instead"
              : invite
                ? "Create administrator account"
                : "Create a driver account"}
          </Button>
        )}
        {!signup && !p && (
          <Button variant="plain" onClick={() => secure(true)}>
            Forgot password?
          </Button>
        )}
        {invite && !p && !hosted && location.protocol === "http:" && (
          <small>
            For the first sign-in, use the username admin and the initial
            password in{" "}
            <code>
              {s.postgres ? "data/postgres-admin.txt" : "data/local-admin.txt"}
            </code>{" "}
            on the host laptop.
          </small>
        )}
      </form>
      <section className="stack tight">
        <h3>Appearance</h3>
        <ThemeSwitcher />
        <Appearance />
      </section>
      {p && (
        <div className="row wrap">
          <Button
            variant="ghost"
            className="grow"
            onClick={() => secure(true)}
          >
            <KeyRound /> Password and sessions
          </Button>
          <Button
            variant="ghost"
            className="grow"
            onClick={async () => {
              const r = await attempt("logout");
              if (r.ok) done();
              else fail(r.message);
            }}
          >
            <LogOut /> Sign out
          </Button>
        </div>
      )}
    </div>
  );
}
