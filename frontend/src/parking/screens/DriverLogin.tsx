import { useEffect } from "react";
import Account from "../Account";
import { link } from "../api";
import { LostNotice } from "../Shell";
import type { Attempt, Snapshot } from "../types";

const toParking = () => location.replace(link("/driver"));

/** The driver sign-in page. Anyone already signed in goes straight to parking. */
export default function DriverLogin({
  s,
  attempt,
}: {
  s: Snapshot;
  attempt: Attempt;
}) {
  const signedIn = !!s.profile;
  useEffect(() => {
    if (signedIn) toParking();
  }, [signedIn]);
  if (signedIn)
    return (
      <main className="page">
        <p role="status">Signed in. Opening parking…</p>
      </main>
    );
  return (
    <main className="page">
      <LostNotice s={s} />
      <div className="gatekeeper">
        <section>
          <h1>Driver sign in</h1>
          <p className="lede">
            Keep your passes on every device, and save your vehicle and
            preferred row.
          </p>
          {s.config.guests && (
            <p className="muted">
              No account?{" "}
              <a className="link" href={link("/driver")}>
                Find parking as a guest
              </a>
            </p>
          )}
        </section>
        <section className="card">
          <Account s={s} attempt={attempt} done={toParking} />
        </section>
      </div>
    </main>
  );
}
