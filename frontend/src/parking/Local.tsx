import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { Skeleton } from "../ui/Bits";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Feedback } from "../ui/Feedback";
import { Brand } from "../ui/Logo";
import { toast } from "../ui/messages";
import Account, { accountTitle } from "./Account";
import { admin, api, ApiError, display, hosted, link, lot, route } from "./api";
import "./parking.css";
import Driver, { DriverTabs } from "./screens/Driver";
import DriverLogin from "./screens/DriverLogin";
import Home from "./screens/Home";
import { TopBar } from "./Shell";
import type { Action, Attempt, Result, Snapshot } from "./types";

const Library = lazy(() => import("./Library"));
const Admin = lazy(() => import("./screens/Admin"));
const Attendant = lazy(() => import("./screens/Attendant"));
const Entrance = lazy(() => import("./screens/Entrance"));

const loading = (
  <>
    <TopBar />
    <main className="page stack">
      <p className="sr-only" role="status">
        Loading parking data…
      </p>
      <Skeleton height={120} />
      <Skeleton height={420} />
    </main>
  </>
);

export default function Local() {
  const library =
    route === "/" && new URLSearchParams(location.search).has("library");
  useEffect(() => {
    if (library) document.title = "Recordings and datasets | EcoPark Vision";
  }, [library]);
  return (
    <>
      {library ? (
        <>
          <TopBar />
          <main className="page">
            <Suspense fallback={<Skeleton height={420} />}>
              <Library />
            </Suspense>
          </main>
        </>
      ) : (
        <Dashboards />
      )}
      <Feedback />
    </>
  );
}

const gateCode = () => location.hash.match(/^#check=(.+)$/)?.[1] || "";

/** Keep the last snapshot on screen, but never present it as current. */
const stale = (s: Snapshot): Snapshot => ({
  ...s,
  lost: true,
  fresh: false,
  free: [],
  bays: s.bays.map((b) => ({ ...b, state: "offline" })),
});

function Dashboards() {
  const [s, show] = useState<Snapshot>();
  const [waited, slow] = useState(false);
  const [account, open] = useState(false);
  const [hash, follow] = useState(location.hash);
  // A scanned entrance code survives a detour to sign in or to another page.
  const [gate, scanned] = useState(gateCode);
  const seq = useRef(0);
  const misses = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const data: Snapshot = await api(
        "state?lot=" + lot + "&display=" + display,
        undefined,
        AbortSignal.timeout(location.protocol === "https:" ? 15000 : 3500),
      );
      if (id !== seq.current) return;
      misses.current = 0;
      show(data);
      return data;
    } catch {
      // One dropped request is not an outage; two in a row are.
      if (id === seq.current && ++misses.current >= 2) {
        show((old) => old && (old.lost ? old : stale(old)));
        slow(true);
      }
    }
  }, []);

  useEffect(() => {
    const page = display
      ? "Entrance display"
      : ({
          "/staff": "Attendant desk",
          "/admin": "Administration",
          "/driver": "Find parking",
          "/driver/login": "Driver sign in",
        }[route] ?? "");
    document.title = (page && page + " | ") + "EcoPark Vision";
    let stop = false,
      timer = 0;
    async function loop() {
      if (stop) return;
      if (!document.hidden) await refresh();
      if (!stop) timer = window.setTimeout(loop, hosted ? 2500 : 850);
    }
    loop();
    const update = () => {
      follow(location.hash);
      if (gateCode()) scanned(gateCode());
      if (!admin) window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", update);
    return () => {
      stop = true;
      clearTimeout(timer);
      window.removeEventListener("hashchange", update);
    };
  }, [refresh]);

  const attempt: Attempt = useCallback(
    async (action, value = "", extra = {}): Promise<Result> => {
      let done: { pass?: Result["pass"] };
      try {
        done = await api("action", { action, value, lot, ...extra });
      } catch (e) {
        void refresh();
        return {
          ok: false,
          message: (e as Error).message,
          status: e instanceof ApiError ? e.status : 0,
        };
      }
      return { ok: true, message: "", status: 200, data: await refresh(), pass: done.pass };
    },
    [refresh],
  );
  const act: Action = useCallback(
    async (...args) => {
      const r = await attempt(...args);
      if (!r.ok) toast(r.message, true);
      return r.ok;
    },
    [attempt],
  );

  if (!s)
    return waited ? (
      <main className="page empty-state connecting">
        <Brand />
        <h1>Connecting to the parking service</h1>
        <p role="status">
          It is not answering yet. This page keeps trying and opens by itself.
        </p>
      </main>
    ) : (
      loading
    );
  if (display)
    return (
      <Suspense fallback={loading}>
        <Entrance s={s} />
      </Suspense>
    );

  const authorized =
    !admin || s.role === "admin" || (route === "/staff" && s.role === "staff");
  const openAccount = () => {
    if (route === "/driver") location.hash = "account";
    else open(true);
  };
  const dialog = account && (
    <Dialog title={accountTitle(s)} close={() => open(false)}>
      <Account
        key={s.profile?.email}
        s={s}
        attempt={attempt}
        done={() => open(false)}
      />
    </Dialog>
  );

  if (!authorized)
    return (
      <>
        <TopBar s={s} />
        <Restricted s={s} attempt={attempt} act={act} />
      </>
    );
  if (route === "/admin")
    return (
      <>
        <Suspense fallback={loading}>
          <Admin s={s} act={act} attempt={attempt} openAccount={openAccount} />
        </Suspense>
        {dialog}
      </>
    );

  if (route === "/driver/login")
    return (
      <>
        <TopBar s={s} />
        <DriverLogin s={s} attempt={attempt} />
      </>
    );

  const page = ["#passes", "#account"].includes(hash) ? hash.slice(1) : "";
  return (
    <>
      <TopBar s={s} openAccount={openAccount}>
        {route === "/driver" && (
          <nav className="topnav" aria-label="Driver pages">
            <DriverTabs page={page} s={s} />
          </nav>
        )}
      </TopBar>
      {route === "/staff" ? (
        <Suspense fallback={loading}>
          <Attendant s={s} act={act} attempt={attempt} />
        </Suspense>
      ) : route === "/driver" ? (
        <Driver s={s} page={page} code={gate} act={act} attempt={attempt} />
      ) : (
        <Home s={s} />
      )}
      {dialog}
    </>
  );
}

function Restricted({
  s,
  attempt,
  act,
}: {
  s: Snapshot;
  attempt: Attempt;
  act: Action;
}) {
  const staff = route === "/staff";
  return (
    <main className="page gatekeeper">
      <section>
        <h1>{staff ? "Attendant desk" : "Administration"}</h1>
        <p className="lede">
          {staff
            ? "Sign in with an attendant or administrator account to verify passes and manage arrivals."
            : "Sign in as the lot administrator to monitor occupancy, manage cameras and change settings."}
        </p>
        <p className="muted">
          Looking for a space? <a className="link" href={link("/driver")}>Find parking</a>{" "}
          works without an account when guests are allowed.
        </p>
      </section>
      <section className="card">
        {s.profile ? (
          <div className="stack">
            <div className="row">
              <ShieldAlert aria-hidden="true" />
              <h2>This account has no access here</h2>
            </div>
            <p>You are signed in as {s.profile.email}.</p>
            {s.role === "staff" && (
              <a className="btn" href={link("/staff")}>
                Go to the attendant desk
              </a>
            )}
            <Button variant="ghost" onClick={() => act("logout")}>
              Use another account
            </Button>
          </div>
        ) : (
          <div className="stack">
            <h2>Sign in</h2>
            <Account
              s={s}
              attempt={attempt}
              done={() => location.assign(link("/"))}
            />
          </div>
        )}
      </section>
    </main>
  );
}
