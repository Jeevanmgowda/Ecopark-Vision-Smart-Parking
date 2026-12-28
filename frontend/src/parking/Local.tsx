import Library, { type Source } from "./Library";
import Emissions from "./Emissions";
import BayStudio, { type BayClient } from "./BayStudio";
import type { Shape } from "./geometry";
import { Appearance, Password, Settings, type Config } from "./Preferences";
import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import jsQR from "jsqr";
import {
  ArrowRight,
  ArrowUpRight,
  Camera,
  CarFront,
  ChartNoAxesCombined,
  CircleParking,
  Clock3,
  Download,
  Leaf,
  MapPinned,
  Maximize,
  Minimize,
  Monitor,
  Navigation,
  Play,
  QrCode,
  Settings2,
  ShieldCheck,
  Ticket,
  UserRound,
  X,
} from "lucide-react";
import { ParkingCanvas } from "./components/ParkingCanvas";
import type { SimulationState } from "./types/simulation";
import "./parking.css";

type Bay = {
  id: string;
  state: string;
  distance: number;
  x: number;
  y: number;
  aisle?: number;
};
type Pass = {
  id: number;
  bay: string;
  state: string;
  created: number;
  expires: number;
  pass: string;
  checked: number;
};
type Profile = {
  name: string;
  email: string;
  vehicle: string;
  preference: string;
  role: string;
};
type Snapshot = {
  postgres?: boolean;
  source?: Source;
  lot: string;
  role: string;
  profile: Profile | null;
  fresh: boolean;
  free: string[];
  used: number;
  bays: Bay[];
  booking: Pass | null;
  history: Pass[];
  minutes: number;
  defaultMinutes: number;
  config: Config;
  code: string;
  now: number;
  until: number;
  active: Pass[];
  staff: Profile[];
  events: { ts: number; note: string }[];
  stats: { ts: number; used: number; capacity: number; free: number }[];
  models: Record<
    string,
    { accuracy: number; precision: number; recall: number; f1: number }
  >;
  camera: string;
  videos: string[];
  uploadLimit: number;
  layout: Shape[];
  forecast: number[];
  forecastModel?: string;
  base?: string;
  feed?: {
    fps: number;
    method: string;
    clock: string;
    frame_size: number[];
    source: { name: string };
    view?: string;
    needs_review?: number;
    accuracy: Record<string, { accuracy: number }>;
  };
};
type Action = (
  a: string,
  v?: string,
  extra?: Record<string, string>,
) => Promise<boolean>;
const route = location.pathname;
const display = route === "/display";
const admin = ["/admin", "/staff"].includes(route);
const hosted = import.meta.env.VITE_ECOPARK_HOSTED === "1";
const lot = hosted
  ? "demo"
  : new URLSearchParams(location.search).get("lot") || "demo";
const lots: Record<string, string> = {
  demo: "Demo lot",
  replay: "Camera replay",
  live: "Live camera",
};
const link = (to: string) => to + "?lot=" + lot;
const clock = (ts: number) =>
  new Date(ts * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const countdown = (seconds: number) => {
  const n = Math.max(0, Math.ceil(seconds));
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
};
const percent = (x: number) => (100 * x).toFixed(1) + "%";
async function api(path: string, body?: object, signal?: AbortSignal) {
  const form = body instanceof FormData;
  const res = await fetch("/local/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "X-Eco": "1",
      ...(!form ? { "Content-Type": "application/json" } : {}),
    },
    body: form ? body : JSON.stringify(body),
    signal: signal || AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw Error(
      typeof err.detail === "string"
        ? err.detail
        : "Check the details and try again.",
    );
  }
  return res.json();
}

function Brand() {
  return (
    <a className="brand" href={link("/")}>
      <span>
        <CircleParking size={23} />
      </span>
      EcoPark <em>Vision</em>
    </a>
  );
}
function LotPicker() {
  if (hosted) return <span className="status">Shared lot · Neon</span>;
  return (
    <select
      aria-label="Parking source"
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
function Code({ value, size = 150 }: { value: string; size?: number }) {
  return (
    <QRCodeSVG
      value={value}
      size={size}
      marginSize={3}
      bgColor="#fff"
      fgColor="#0e2430"
    />
  );
}

function Scanner({
  submit,
  staff = false,
}: {
  submit: (s: string) => void;
  staff?: boolean;
}) {
  const [fail, error] = useState("");
  const [open, toggle] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  const send = useRef(submit);
  useEffect(() => {
    send.current = submit;
  }, [submit]);
  useEffect(() => {
    if (!open) return;
    let ended = false,
      stream: MediaStream | undefined;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    function read(src: CanvasImageSource, w: number, h: number) {
      const scale = Math.min(1, 900 / w);
      canvas.width = w * scale;
      canvas.height = h * scale;
      ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
      const code = jsQR(
        ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        canvas.width,
        canvas.height,
      );
      if (code) {
        toggle(false);
        send.current(code.data.split("#check=").pop()!);
        return true;
      }
      return false;
    }
    const file = document.getElementById("qrfile") as HTMLInputElement;
    file.onchange = async () => {
      if (file.files?.[0]) {
        const img = await createImageBitmap(file.files[0]);
        if (!read(img, img.width, img.height)) error("No QR found. Try again.");
        img.close();
      }
    };
    if (navigator.mediaDevices?.getUserMedia)
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: "environment" } })
        .then((s) => {
          if (ended) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          stream = s;
          if (ref.current) ref.current.srcObject = s;
        })
        .catch(() => error("Use a photo or enter the code below."));
    const timer = setInterval(() => {
      const v = ref.current;
      if (v?.videoWidth) read(v, v.videoWidth, v.videoHeight);
    }, 300);
    return () => {
      ended = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open]);
  return (
    <div className="stack">
      <button className="soft" onClick={() => toggle(!open)}>
        <QrCode />
        {open
          ? "Close scanner"
          : staff
            ? "Scan driver pass"
            : "Scan entrance QR"}
      </button>
      {open && (
        <>
          <video muted playsInline autoPlay ref={ref} />
          <label>
            Take or upload a QR photo
            <input
              id="qrfile"
              type="file"
              capture="environment"
              accept="image/*"
            />
          </label>
          {fail}
        </>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          submit(String(new FormData(e.currentTarget).get("code")).trim());
          e.currentTarget.reset();
        }}
      >
        <input
          required
          name="code"
          aria-label="Check-in code"
          placeholder={staff ? "Pass code" : "6-digit gate code"}
          autoComplete="off"
        />
        <button>Verify</button>
      </form>
    </div>
  );
}

function Account({
  s,
  act,
  close,
}: {
  s: Snapshot;
  act: Action;
  close: () => void;
}) {
  const [signup, set] = useState(false);
  const [security, secure] = useState(false);
  const p = s.profile;
  const invite = route === "/admin";
  return (
    <section className="panel stack">
      <div className="between">
        <h2>
          {p
            ? "My account"
            : signup
              ? invite
                ? "Create administrator account"
                : "Create driver account"
              : "Sign in"}
        </h2>
        <button className="plain" aria-label="Close account" onClick={close}>
          <X />
        </button>
      </div>
      {security ? (
        <>
          <Password mode={p ? "change" : "reset"} />
          <button className="plain" onClick={() => secure(false)}>
            Back
          </button>
        </>
      ) : (
        <>
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const fields = Object.fromEntries(
                new FormData(e.currentTarget),
              ) as Record<string, string>;
              if (
                await act(
                  p
                    ? "profile"
                    : signup
                      ? invite
                        ? "joinAdmin"
                        : "register"
                      : "login",
                  "",
                  fields,
                )
              ) {
                if (admin && !p && !signup) location.reload();
                else close();
              }
            }}
          >
            {(signup || p) && (
              <label>
                Name
                <input
                  name="name"
                  maxLength={64}
                  required
                  defaultValue={p?.name}
                />
              </label>
            )}
            {!p ? (
              <>
                <label>
                  {signup ? "Email" : "Email or admin username"}
                  <input
                    name="email"
                    autoComplete="username"
                    required
                    type={signup ? "email" : "text"}
                  />
                </label>
                {signup && invite && (
                  <label>
                    Administrator invitation code
                    <input required name="code" autoComplete="one-time-code" />
                    <small>
                      Ask a signed-in administrator to generate a code for this
                      email in Settings → Team.
                    </small>
                  </label>
                )}
                <label>
                  Password
                  <input
                    name="password"
                    required
                    type="password"
                    minLength={signup && invite ? 10 : 8}
                    autoComplete={signup ? "new-password" : "current-password"}
                  />
                </label>
              </>
            ) : (
              <>
                <p>
                  {p.email} · {s.role}
                </p>
                <label>
                  Vehicle registration
                  <input
                    name="vehicle"
                    defaultValue={p.vehicle}
                    maxLength={32}
                  />
                </label>
                <label>
                  Preferred row
                  <select name="preference" defaultValue={p.preference}>
                    {["Nearest", "A", "B", "C", "D"].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <button>
              {p ? "Save changes" : signup ? "Register" : "Sign in"}
            </button>
          </form>
          {p ? (
            <button className="soft" onClick={() => act("logout").then(close)}>
              Sign out
            </button>
          ) : admin && !invite ? null : (
            <button className="plain" onClick={() => set(!signup)}>
              {signup
                ? "Sign in instead"
                : invite
                  ? "Create administrator account"
                  : "Create a driver account"}
            </button>
          )}
          {route === "/admin" &&
            !p &&
            !hosted &&
            location.protocol === "http:" && (
              <small>
                For the first login, use admin and the initial password in{" "}
                {s.postgres
                  ? "data/postgres-admin.txt"
                  : "data/local-admin.txt"}{" "}
                on the host laptop.
              </small>
            )}
          {p && <Appearance />}
          {!signup && (
            <button className="plain" onClick={() => secure(true)}>
              {p ? "Password & sessions" : "Forgot password?"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function MapView({
  s,
  selected,
  pick,
}: {
  s: Snapshot;
  selected: string;
  pick: (id: string) => void;
}) {
  const target = s.bays.find((b) => b.id === selected);
  const [list, change] = useState(!!s.source || lot !== "demo");
  return (
    <section className="panel mapPanel">
      <div className="between">
        <h2>{s.source?.title || "Parking spaces"}</h2>
        <div className="switch">
          {["Map", "List"].map((v, i) => (
            <button
              key={v}
              onClick={() => change(!!i)}
              className={list === !!i ? "on" : ""}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {!s.bays.length ? (
        <div className="empty">
          <Camera size={40} />
          <h2>No feed connected</h2>Start a source and mark spaces in the admin
          camera view.
        </div>
      ) : list ? (
        <div className="gridList">
          {s.bays.map((b) => (
            <button
              key={b.id}
              className={b.state + (b.id === selected ? " chosen" : "")}
              disabled={b.state !== "free" || !!s.booking}
              onClick={() => pick(b.id)}
            >
              {b.id} · {b.state}
            </button>
          ))}
        </div>
      ) : (
        <div
          className={
            "lotmap " + (!s.source && lot === "demo" ? "virtual" : "photo")
          }
        >
          {!s.source && lot === "demo" && (
            <>
              <span className="entrance">↑ IN</span>
              <span className="exit">OUT ↑</span>
              <div className="lane top" />
              <div className="lane bottom" />
            </>
          )}
          {target && s.fresh && target.aisle && (
            <svg viewBox="0 0 960 580" aria-label="Path from entrance">
              <path
                d={`M76 580 V${target.aisle * 580} H${target.x * 960} V${target.y * 580}`}
                fill="none"
                stroke="#6ff5cf"
                strokeWidth="7"
                strokeDasharray="14 8"
              />
            </svg>
          )}
          {s.bays.map((b) => (
            <button
              key={b.id}
              style={{ left: b.x * 100 + "%", top: b.y * 100 + "%" }}
              className={b.state + (b.id === selected ? " chosen" : "")}
              aria-label={b.id + " " + b.state}
              disabled={b.state !== "free" || !!s.booking}
              onClick={() => pick(b.id)}
            >
              {b.state === "occupied" && <CarFront />}
              {b.id}
            </button>
          ))}
        </div>
      )}
      <div className="legend">
        {["Free", "Occupied", "Held", "Selected"].map((x) => (
          <span key={x}>
            <i className={x.toLowerCase()} />
            {x}
          </span>
        ))}
      </div>
    </section>
  );
}

function Driver({ s, act }: { s: Snapshot; act: Action }) {
  const [picked, pick] = useState("");
  const [confirm, set] = useState(false);
  const b = s.booking;
  const sel = b
    ? b.bay
    : s.free.includes(picked)
      ? picked
      : s.free.find((x) => x.startsWith(s.profile?.preference + "-")) ||
        s.free[0];
  const target = s.bays.find((x) => x.id === sel);
  const check = (v: string) => act("check", v);
  const hasCode = location.hash.match(/^#check=(\d{6})$/)?.[1];
  return (
    <>
      <div className="heading">
        <div>
          <small>DRIVER PORTAL</small>
          <h1>{b ? "Your parking pass" : "Find a space"}</h1>
        </div>
        <strong className="count">
          {s.fresh ? s.free.length : "–"}{" "}
          <span>available / {s.bays.length}</span>
        </strong>
      </div>
      <div className={"columns " + (b ? "booked" : "")}>
        <MapView s={s} selected={sel} pick={pick} />
        <div className="stack">
          <section className="panel stack">
            <div className="between">
              <small>
                {b
                  ? "PASS #" + b.id
                  : sel === s.free[0]
                    ? "NEAREST AVAILABLE"
                    : "YOUR SELECTION"}
              </small>
              <Navigation />
            </div>
            <strong className="large">
              {sel || (!s.fresh ? "Offline" : b ? "Waiting" : "Full")}
            </strong>
            {target && s.fresh && (
              <p>
                {!s.source && lot === "demo"
                  ? "From the entrance, turn right at the " +
                    (target.aisle! > 0.5 ? "first" : "second") +
                    " aisle · " +
                    target.distance +
                    " m"
                  : "Use the camera map to locate your bay."}
              </p>
            )}
            {!s.fresh && (
              <p>
                Waiting for a fresh observation. Directions and new bookings are
                paused.
              </p>
            )}
            {!b ? (
              <>
                <button
                  disabled={
                    !sel ||
                    !s.fresh ||
                    !s.config.accepting ||
                    (!s.config.guests && !s.profile)
                  }
                  onClick={() => act("reserve", sel)}
                >
                  {!s.config.accepting
                    ? "Reservations paused"
                    : !s.config.guests && !s.profile
                      ? "Sign in to reserve"
                      : "Reserve space"}{" "}
                  <ArrowRight />
                </button>
                <small>
                  Held for {s.minutes} minutes ·{" "}
                  {s.profile
                    ? "Signed in"
                    : s.config.guests
                      ? "No account needed"
                      : "Account required"}
                </small>
              </>
            ) : (
              <>
                <div className="between">
                  <b>{b.state.toUpperCase()}</b>
                  {!b.checked && (
                    <span className="row">
                      <Clock3 />
                      {countdown(b.expires - s.now)}
                    </span>
                  )}
                </div>
                {b.state === "waiting" && (
                  <p>
                    You have priority for the next suitable space until your
                    pass expires.
                  </p>
                )}
                {b.state === "offer" && (
                  <button onClick={() => act("accept", b.bay)}>
                    Accept {b.bay}
                  </button>
                )}
                {b.state === "conflict" && (
                  <>
                    <p>There’s a vehicle here. Is it yours?</p>
                    <button onClick={() => set(true)}>Yes, check me in</button>
                    <button className="soft" onClick={() => act("replace")}>
                      No, find another space
                    </button>
                  </>
                )}
                {(b.state === "held" ||
                  (b.state === "conflict" && confirm)) && (
                  <>
                    <div className="center">
                      <Code value={b.pass} />
                      <small>
                        Show staff this pass or use the entrance code
                      </small>
                      <code>{b.pass}</code>
                    </div>
                    {hasCode && (
                      <button onClick={() => check(hasCode)}>
                        Confirm entrance scan
                      </button>
                    )}
                    <Scanner submit={check} />
                  </>
                )}
                {b.state === "checked" && (
                  <p>
                    Checked in. Waiting for the camera to confirm occupancy.
                  </p>
                )}
                {b.state === "parked" && (
                  <p>
                    Parking confirmed. The session ends when the space clears.
                  </p>
                )}
                {!b.checked && (
                  <button
                    className="plain danger"
                    onClick={() => act("cancel")}
                  >
                    Cancel reservation
                  </button>
                )}
              </>
            )}
          </section>
          {s.forecast && (
            <section className="panel">
              <h3>Availability forecast</h3>
              <div className="between">
                {s.forecast.map((n, i) => (
                  <p key={i}>
                    +{[15, 30, 60][i]} min
                    <br />
                    <b>{n} free</b>
                  </p>
                ))}
              </div>
              <small>
                {s.forecastModel
                  ? "60 min uses a demand model trained for " +
                    s.forecastModel +
                    ". Earlier intervals hold current availability."
                  : "Baseline assumes current availability holds."}
              </small>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function Entrance({ s }: { s: Snapshot }) {
  const next = s.free[0];
  return (
    <main className="gate">
      <div className="between">
        <Brand />
        <LotPicker />
      </div>
      <div className="sign">
        <div>
          <small>
            {s.config.name} · {s.source?.title || lots[lot]} · ENTRANCE
          </small>
          <strong>{s.fresh ? s.free.length : "–"}</strong>
          <h1>
            {!s.fresh
              ? "Feed unavailable"
              : next
                ? "Spaces available"
                : "No standard spaces"}
          </h1>
          {next && (
            <h2>
              <ArrowUpRight /> Next space · {next}
            </h2>
          )}
        </div>
        <section className="center">
          {s.code ? (
            <>
              <Code
                value={
                  (s.base || location.origin) +
                  link("/driver") +
                  "#check=" +
                  s.code
                }
                size={240}
              />
              <h2>Check in at the gate</h2>
              <b>{s.code}</b>
              <p>Code refreshes in {countdown(s.until - s.now)}</p>
            </>
          ) : (
            <>
              <h2>Check in at the entrance</h2>
              <a href={link("/staff")}>Staff sign-in to enable the gate code</a>
            </>
          )}
        </section>
      </div>
    </main>
  );
}

function Simulator({ act }: { act: Action }) {
  const ref = useRef<SimulationState>(null!);
  const [sim, show] = useState<SimulationState>();
  const [step, tour] = useState(-1);
  const [fail, setFail] = useState(false);
  useEffect(() => {
    let end = false;
    async function next() {
      if (end) return;
      if (document.hidden) {
        setTimeout(next, 800);
        return;
      }
      try {
        const data = await api("animation");
        if (end) return;
        ref.current = data;
        show(data);
        setFail(false);
      } catch {
        setFail(true);
      }
      if (!end)
        setTimeout(
          next,
          hosted
            ? 650
            : document.documentElement.classList.contains("reduce")
              ? 500
              : location.protocol === "https:" ? 180 : 70,
        );
    }
    next();
    return () => {
      end = true;
    };
  }, []);
  if (!sim || fail)
    return (
      <div className="panel">
        {fail ? "Simulator disconnected" : "Loading traffic…"}
      </div>
    );
  const steps = [
    "Open the driver portal in a second tab and reserve a space. Watch it turn amber.",
    "Click the held space here to send another vehicle into it. Wait for occupancy confirmation.",
    "In the driver portal, request another space and accept the offer.",
    "Enter the code from the entrance display. Click the new space in this view to simulate parking.",
    "Click the parked vehicle to trigger departure. Check the activity log and estimated savings.",
  ];
  return (
    <>
      <div className="between">
        <p>Simulated traffic · detection labels are illustrative</p>
        <button className="soft" onClick={() => tour(step < 0 ? 0 : -1)}>
          <Play />
          {step < 0 ? "Guided tour" : "End tour"}
        </button>
      </div>
      {step >= 0 && (
        <div className="notice between">
          {step + 1}/5 · {steps[step]}
          <button onClick={() => tour(step === 4 ? -1 : step + 1)}>
            {step === 4 ? "Finish" : "Next"}
          </button>
        </div>
      )}
      <div className="columns">
        <div className="panel canvas">
          <ParkingCanvas simRef={ref} onSlotClick={(id) => act("bay", id)} />
          <p>
            Click a space to dispatch a car or release a parked car. A held
            space triggers a conflict test.
          </p>
        </div>
        <div className="panel stack">
          <h2>Traffic controls</h2>
          <div className="row">
            <button onClick={() => act("arrive")}>Arrive</button>
            <button className="soft" onClick={() => act("leave")}>
              Depart
            </button>
          </div>
          <div className="row">
            <button className="soft" onClick={() => act("pedestrian")}>
              Pedestrian
            </button>
            <button className="soft" onClick={() => act("rush")}>
              Rush hour
            </button>
          </div>
          <label>
            Weather
            <select
              value={sim.weather}
              onChange={(e) => act("weather", e.target.value)}
            >
              {["day", "shadows", "rain", "night"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Traffic speed
            <select
              value={sim.simSpeed}
              onChange={(e) => act("speed", e.target.value)}
            >
              {[0.5, 1, 2, 3].map((x) => (
                <option key={x} value={x}>
                  {x}×
                </option>
              ))}
            </select>
          </label>
          {(
            [
              ["autoTraffic", "Automatic traffic"],
              ["showYoloOverlay", "Detection boxes"],
              ["showGuidancePath", "Guidance path"],
            ] as const
          ).map(([key, name]) => (
            <label className="row" key={key}>
              <input
                type="checkbox"
                checked={sim[key]}
                onChange={() => act(key)}
              />
              {name}
            </label>
          ))}
          <button className="soft" onClick={() => act("legacy")}>
            {sim.detectionMode === "ai"
              ? "Compare legacy threshold"
              : "Return to simulation"}
          </button>
          <small>
            Simulated threshold errors · {sim.metrics.activeLegacyErrors}
          </small>
          <button onClick={() => act("paused")}>
            {sim.paused ? "Resume" : "Pause traffic"}
          </button>
          <button
            className="plain danger"
            onClick={() => {
              if (confirm("Clear demo passes, traffic and demo history?"))
                act("reset");
            }}
          >
            Reset demo
          </button>
        </div>
      </div>
      <div className="tiles">
        {[
          ["Guided arrivals", sim.metrics.vehiclesGuided],
          ["Estimated CO₂ saved", sim.metrics.co2SavedGrams + " g"],
          ["Fuel saved", sim.metrics.fuelSavedMl + " ml"],
          ["Idling avoided", sim.metrics.idlingSavedSeconds + " s"],
        ].map(([x, n]) => (
          <section className="panel" key={x}>
            <small>{x}</small>
            <h2>{n}</h2>
          </section>
        ))}
      </div>
      <small>
        Simulation assumes 0.308 g CO₂ per second and 7.9 ml fuel per idle
        minute.
      </small>
    </>
  );
}

const bayClient: BayClient = {
  call: (path, body) =>
    api("bays" + path, body, AbortSignal.timeout(body instanceof FormData ? 600000 : 60000)),
  file: async (path) => "/local/bays" + path,
  quick: () => api("detect", undefined, AbortSignal.timeout(60000)),
  // Only the stored fields: a drawn layout never carries its evidence back.
  save: (shapes) =>
    api(
      "layout",
      shapes.map(({ id, type, poly, confidence, inferred, review, approved }) => ({
        id, type, poly, confidence, inferred, review, approved,
      })),
      AbortSignal.timeout(60000),
    ),
};

function CameraPage({ s, act }: { s: Snapshot; act: Action }) {
  const [kind, set] = useState("video");
  const [v, value] = useState(
    s.videos.find((x) => x.startsWith("camera_demo")) || s.videos[0] || "",
  );
  const [err, msg] = useState("");
  const [busy, wait] = useState(false);
  // The layout the studio was opened with; every poll brings a new array. null = studio closed.
  const [initial, open] = useState<Shape[] | null>(null);
  const [fresh, detectNow] = useState(false);
  const [rev, update] = useState(0);
  const feed = s.feed;
  async function start(source: string, input: string) {
    wait(true);
    msg("");
    try {
      const r = await api(
        "source",
        { action: source, value: input },
        AbortSignal.timeout(90000),
      );
      location.assign("/admin?lot=" + r.lot + "#Camera");
    } catch (e) {
      msg(String(e));
    } finally {
      wait(false);
    }
  }
  // Request the next frame only after this one arrives: a timer would abort
  // slow loads over the internet and the picture would stop updating.
  const video = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    // Esc and F11 leave full screen without our button.
    const changed = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  const toggleFull = () =>
    (document.fullscreenElement
      ? document.exitFullscreen()
      : video.current!.requestFullscreen()
    ).catch(() => msg("Full screen is not available in this browser."));
  const asked = useRef(0);
  const timer = useRef(0);
  function next(delay: number) {
    clearTimeout(timer.current);
    const wait = Math.max(0, delay - (performance.now() - asked.current));
    timer.current = window.setTimeout(function ask() {
      if (document.hidden) {
        timer.current = window.setTimeout(ask, 1000);
        return;
      }
      asked.current = performance.now();
      update((n) => n + 1);
    }, wait);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  // The studio shows live statuses, so its picture must not stay on an old frame.
  useEffect(() => {
    if (!initial) return;
    const often = setInterval(() => !document.hidden && update((n) => n + 1), 3000);
    return () => clearInterval(often);
  }, [initial]);
  // A new upload goes straight to calibration unless its bays were saved before.
  const waiting = !!feed?.frame_size && (!s.layout.length || !!feed.needs_review);
  useEffect(() => {
    if (!feed?.frame_size || !sessionStorage.getItem("calibrate")) return;
    sessionStorage.removeItem("calibrate");
    if (waiting) {
      detectNow(true);
      open(s.layout);
    }
  }, [feed?.frame_size, waiting, s.layout]);
  return (
    <>
      <section className="panel stack">
        <h2>Connect a source</h2>
        <div className="row wrap">
          <select
            aria-label="Source type"
            value={kind}
            onChange={(e) => {
              set(e.target.value);
              value(
                (
                  {
                    webcam: "0",
                    video: s.videos[0],
                    dataset: "UFPR04",
                  } as Record<string, string>
                )[e.target.value] || "",
              );
            }}
          >
            <option value="video">Recording</option>
            <option value="webcam">Webcam</option>
            <option value="url">CCTV stream</option>
            <option value="dataset">PKLot photos</option>
            <option value="picamera">Pi Camera</option>
          </select>
          {kind === "video" || kind === "dataset" ? (
            <select
              aria-label="Recording"
              value={v}
              onChange={(e) => value(e.target.value)}
            >
              {(kind === "video"
                ? s.videos
                : ["UFPR04", "UFPR05", "PUCPR"]
              ).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          ) : (
            kind !== "picamera" && (
              <input
                value={v}
                placeholder={kind === "webcam" ? "Device index" : "rtsp://…"}
                onChange={(e) => value(e.target.value)}
              />
            )
          )}
          <button disabled={busy} onClick={() => start(kind, v)}>
            {busy ? "Connecting…" : "Connect"}
          </button>
          {feed && (
            <button
              className="soft"
              disabled={busy}
              onClick={() => start("disconnect", "")}
            >
              Disconnect
            </button>
          )}
        </div>
        <label>
          Upload and play a video
          <input
            type="file"
            accept="video/*"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file && file.size > s.uploadLimit) {
                msg(
                  `Videos up to ${Math.floor(s.uploadLimit / 1e6)} MB can be uploaded here. Use the desktop app for longer recordings.`,
                );
                e.target.value = "";
              } else if (file) {
                const fd = new FormData();
                fd.set("video", file);
                wait(true);
                try {
                  const r = await api(
                    "upload",
                    fd,
                    AbortSignal.timeout(120000),
                  );
                  sessionStorage.setItem("calibrate", "1");
                  await start("video", r.name);
                } catch (e) {
                  msg(String(e));
                  wait(false);
                }
              }
            }}
          />
        </label>
        {err && <p role="alert">{err}</p>}
      </section>
      {feed?.frame_size && (
        <section className="panel stack">
          <div className="between">
            <h2>{feed.source.name}</h2>
            <select
              aria-label="Classifier"
              value={feed.method}
              onChange={(e) => act("method", e.target.value)}
            >
              {["ensemble", "cnn", "hog_svm", "threshold"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
          <p>
            {Number(feed.fps).toFixed(1)} fps · {s.layout.length} bays ·{" "}
            {feed.accuracy?.[feed.method]
              ? "Replay accuracy " +
                percent(feed.accuracy[feed.method].accuracy)
              : "No reference labels"}
          </p>
          {feed.view === "changed" && (
            <p role="alert">
              The camera view has changed, so occupancy is paused. Recalibrate
              the bays, or point the camera back.
            </p>
          )}
          {!initial && waiting && (
            <p role="alert">
              {s.layout.length
                ? `${feed.needs_review} automatically detected bays need review. Drivers are not sent to them until you approve and save the layout.`
                : "No bays are set up for this camera yet."}
            </p>
          )}
          {initial ? (
            <BayStudio
              key={feed.source.name}
              client={bayClient}
              image={`/local/frame?raw=true&t=${rev}`}
              size={feed.frame_size}
              saved={initial}
              autoDetect={fresh}
              onSaved={() => open(null)}
              onClose={() => open(null)}
            />
          ) : (
            <>
              <div className="cameraView" ref={video}>
                <img
                  src={"/local/frame?t=" + rev}
                  alt="Parking camera with occupancy predictions"
                  onLoad={() => next(350)}
                  onError={() => next(1500)}
                  onDoubleClick={toggleFull}
                />
                {document.fullscreenEnabled && (
                  <button
                    aria-label={full ? "Exit full screen" : "Full screen"}
                    title={full ? "Exit full screen" : "Full screen"}
                    onClick={toggleFull}
                  >
                    {full ? <Minimize /> : <Maximize />}
                  </button>
                )}
              </div>
              <div className="row wrap">
                <button
                  onClick={() => {
                    detectNow(false);
                    open(s.layout);
                  }}
                >
                  {waiting ? "Review parking bays" : "Edit parking bays"}
                </button>
                <button
                  className="soft"
                  onClick={() => {
                    detectNow(true);
                    open(s.layout);
                  }}
                >
                  Recalibrate
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

function Desk({ s, act }: { s: Snapshot; act: Action }) {
  return (
    <div className="columns">
      <section className="panel stack">
        <h2>Active reservations</h2>
        {!s.active.length && <p>No current reservations.</p>}
        {s.active.map((b) => (
          <div className="between item" key={b.id}>
            <strong>
              #{b.id} · {b.bay || "Queue"}
            </strong>
            <span>{b.state}</span>
            {!b.checked ? (
              countdown(b.expires - s.now)
            ) : (
              <button
                className="soft"
                onClick={() => {
                  if (confirm(`Release this ${b.state} space?`))
                    act("release", String(b.id));
                }}
              >
                {b.state === "checked" &&
                s.now - b.checked > s.config.noShow * 60
                  ? "No-show · "
                  : ""}
                Release
              </button>
            )}
          </div>
        ))}
        <h3>Activity log</h3>
        {s.events.map((e, i) => (
          <div key={i} className="item">
            <small>{clock(e.ts)}</small> {e.note}
          </div>
        ))}
      </section>
      <section className="panel stack">
        <h2>Staff verification</h2>
        <Scanner staff submit={(v) => act("redeem", v)} />
      </section>
    </div>
  );
}

function Reports({ s }: { s: Snapshot }) {
  return (
    <>
      <section className="panel stack">
        <div className="between">
          <h2>Occupied spaces</h2>
          <a className="button" href={"/local/export?lot=" + lot}>
            <Download /> CSV
          </a>
        </div>
        {!!s.stats.length && (
          <>
            <div className="bars">
              {s.stats.map((r) => (
                <div
                  key={r.ts}
                  title={clock(r.ts) + " · " + r.used + " occupied"}
                  style={{
                    height: Math.max(1, (r.used / r.capacity) * 100) + "%",
                  }}
                />
              ))}
            </div>
            <div className="between">
              <small>{clock(s.stats[0].ts)}</small>
              <small>{clock(s.stats.at(-1)!.ts)}</small>
            </div>
          </>
        )}
        <small>
          {s.source?.title || lots[lot]} · Latest {s.stats.length} readings,
          sampled every 10 seconds when available
        </small>
      </section>
      {!hosted && (
        <section className="panel stack">
          <h2>
            <Leaf /> Sustainability
          </h2>
          <p>See the CO₂, fuel and search time that guidance avoids.</p>
          <a className="button soft" href="#Emissions">
            Open emissions
          </a>
        </section>
      )}
      <section className="panel stack">
        <h2>Model evaluation</h2>
        <small>
          11,990 held-out real crops · occupied is the positive class
        </small>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {["Method", "Accuracy", "Precision", "Recall", "F1"].map(
                  (x) => (
                    <th key={x}>{x}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {Object.entries(s.models).map(([k, m]) => (
                <tr key={k}>
                  <td>{k}</td>
                  {[m.accuracy, m.precision, m.recall, m.f1].map((v, i) => (
                    <td key={i}>{percent(v)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          The ensemble uses 65% CNN and 35% HOG-SVM at a 0.55 cutoff. Camera
          replay scores can vary by lighting and location.
        </p>
      </section>
    </>
  );
}

function Admin({ s, act }: { s: Snapshot; act: Action }) {
  const [page, tab] = useState(location.hash.slice(1) || "Overview");
  useEffect(() => {
    const update = () => tab(location.hash.slice(1) || "Overview");
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const pages = [
    "Overview",
    "Simulator",
    "Camera",
    "Reservations",
    "Reports",
    ...(hosted ? [] : ["Emissions"]),
    "Settings",
  ];
  const icons = [
    MapPinned,
    Play,
    Camera,
    Ticket,
    ChartNoAxesCombined,
    ...(hosted ? [] : [Leaf]),
    Settings2,
  ];
  return (
    <div className="admin">
      <nav>
        {pages.map((p, i) => {
          const Icon = icons[i];
          return (
            <button
              key={p}
              className={page === p ? "current" : ""}
              onClick={() => {
                tab(p);
                location.hash = p;
              }}
            >
              <Icon />
              {p}
            </button>
          );
        })}
      </nav>
      <div className="stack work">
        <div className="between">
          <h1>{page}</h1>
          <LotPicker />
        </div>
        {s.source && (
          <p className="notice">
            Shared lot · {s.source.title}{" "}
            {s.source.playing ? "· Replaying" : ""}
          </p>
        )}
        {s.fresh && s.free.length <= s.config.lowSpaces && (
          <div className="notice">
            Low availability · {s.free.length} spaces available
          </div>
        )}
        {s.active.some((b) =>
          ["conflict", "waiting", "offer"].includes(b.state),
        ) && (
          <div className="notice">
            Reservation conflict · Review the reservations desk
          </div>
        )}
        {page === "Overview" && (
          <>
            <div className="tiles">
              {[
                ["Available", s.fresh ? s.free.length : "–"],
                ["Occupied", s.fresh ? s.used : "–"],
                ["Total bays", s.bays.length],
                ["Active passes", s.active.length],
              ].map(([x, n]) => (
                <section key={x} className="panel">
                  <small>{x}</small>
                  <h2>{n}</h2>
                </section>
              ))}
            </div>
            <MapView
              s={s}
              selected={s.free[0]}
              pick={() => tab("Reservations")}
            />
            <Desk s={s} act={act} />
          </>
        )}
        {page === "Simulator" &&
          (!s.source && lot === "demo" ? (
            <Simulator act={act} />
          ) : (
            <a
              className="button"
              href={hosted ? "#Camera" : "/admin?lot=demo#Simulator"}
            >
              {hosted
                ? "Restore the simulator in Camera"
                : "Switch to demo lot"}
            </a>
          ))}
        {page === "Camera" &&
          (hosted ? (
            <Library manage source={s.source} />
          ) : (
            <CameraPage s={s} act={act} />
          ))}
        {page === "Reservations" && <Desk s={s} act={act} />}
        {page === "Reports" && <Reports s={s} />}
        {page === "Emissions" && !hosted && <Emissions lot={lot} />}
        {page === "Settings" && (
          <Settings
            config={s.config}
            minutes={s.defaultMinutes}
            staff={s.staff}
            role={(v, email) => act("staff", v, { email })}
          />
        )}
      </div>
    </div>
  );
}

function Home({ s }: { s: Snapshot }) {
  const choices = [
    {
      path: "/driver",
      title: "Driver",
      icon: CarFront,
      copy: "Find a space, reserve it and check in at the gate.",
      action: s.booking ? "View my pass" : "Find parking",
    },
    {
      path: "/staff",
      title: "Attendant",
      icon: QrCode,
      copy: "Scan passes, review arrivals and handle parking conflicts.",
      action: "Open check-in desk",
    },
    {
      path: "/admin",
      title: "Administrator",
      icon: ShieldCheck,
      copy: "Monitor cameras, run the simulator and manage the lot.",
      action: "Manage parking",
    },
    {
      path: "/display",
      title: "Entrance display",
      icon: Monitor,
      copy: "Show available spaces, directions and the rotating gate code.",
      action: "Open display",
    },
  ];
  return (
    <div className="stack landing">
      <section className="hero">
        <div>
          <small>
            {s.source?.title || lots[lot]} ·{" "}
            {s.fresh ? "Connected" : "Awaiting source"}
          </small>
          <h1>
            {s.config.name === "EcoPark Vision"
              ? "Parking at a glance"
              : s.config.name}
          </h1>
          <p>
            {s.fresh ? (
              <>
                <strong>{s.free.length}</strong> of {s.bays.length} spaces
                available
              </>
            ) : (
              "Select a connected lot or start a camera in Admin."
            )}
          </p>
        </div>
        <div className="overviewGraphic" aria-hidden="true">
          {s.bays
            .slice(0, 24)
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((b) => (
              <div key={b.id} className={b.state}>
                {b.state === "occupied" ? <CarFront /> : b.id}
              </div>
            ))}
        </div>
      </section>
      <div className="between">
        <h2>Choose your dashboard</h2>
        <a className="button" href="/?library=1">
          <Camera size={18} />
          Recordings & datasets
        </a>
        <LotPicker />
      </div>
      <div className="portals">
        {choices.map(({ path, title, icon: Icon, copy, action }) => (
          <a key={path} href={link(path)} className="panel portal">
            <span>
              <Icon />
            </span>
            <h2>{title}</h2>
            <p>{copy}</p>
            <b>
              {action} <ArrowRight size={17} />
            </b>
          </a>
        ))}
      </div>
    </div>
  );
}

function Attendant({ s, act }: { s: Snapshot; act: Action }) {
  const [tab, set] = useState("Check-in");
  const [query, search] = useState("");
  const [verified, show] = useState("");
  const flagged = (p: Pass) =>
    ["conflict", "waiting", "offer"].includes(p.state) ||
    (p.state === "checked" && s.now - p.checked > s.config.noShow * 60);
  const list = s.active.filter(
    (b) =>
      (tab !== "Exceptions" || flagged(b)) &&
      ("#" + b.id + " " + (b.bay || "queue"))
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="stack attendant">
      <div className="between">
        <div>
          <small>GATE OPERATIONS</small>
          <h1>Attendant desk</h1>
        </div>
        <LotPicker />
      </div>
      <div className="tiles">
        {[
          ["Expected arrivals", s.active.filter((p) => !p.checked).length],
          ["Checked in", s.active.filter((p) => p.state === "checked").length],
          ["Parked", s.active.filter((p) => p.state === "parked").length],
          ["Needs attention", s.active.filter(flagged).length],
        ].map(([key, n]) => (
          <section className="panel" key={key}>
            <small>{key}</small>
            <h2>{n}</h2>
          </section>
        ))}
      </div>
      {!s.fresh && (
        <div className="notice">No fresh camera data. Check-in is paused.</div>
      )}
      <div className="deskGrid">
        <section className="panel stack verifier">
          <QrCode size={34} />
          <h2>Verify a pass</h2>
          <p>
            Scan the driver’s QR or enter the private code shown below their
            pass.
          </p>
          <Scanner
            staff
            submit={async (v) => {
              show("");
              if (await act("redeem", v))
                show("Pass accepted · " + clock(s.now));
            }}
          />
          {verified && <b role="status">{verified}</b>}
          <a href={link("/display")} target="_blank" className="button soft">
            Entrance display <ArrowUpRight />
          </a>
        </section>
        <section className="panel stack">
          <div className="switch">
            {["Check-in", "Exceptions", "Activity"].map((p) => (
              <button
                key={p}
                className={tab === p ? "on" : ""}
                onClick={() => set(p)}
              >
                {p}
              </button>
            ))}
          </div>
          {tab === "Activity" ? (
            <>
              {!s.events.length && <p>No activity yet.</p>}
              {s.events.map((e, i) => (
                <div key={i} className="item">
                  <small>{clock(e.ts)}</small> {e.note}
                </div>
              ))}
            </>
          ) : (
            <>
              <input
                placeholder="Find a bay or pass number"
                aria-label="Find a bay or pass number"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {!list.length && (
                <div className="empty">
                  <Ticket size={34} />
                  <h3>
                    {tab === "Exceptions"
                      ? "No unresolved exceptions"
                      : "No matching passes"}
                  </h3>
                  <p>New reservations appear here automatically.</p>
                </div>
              )}
              {list.map((b) => (
                <div
                  className={"between item " + (flagged(b) ? "notice" : "")}
                  key={b.id}
                >
                  <strong>
                    #{b.id} · {b.bay || "Queue"}
                  </strong>
                  <span>{b.state}</span>
                  {!b.checked ? (
                    <b>{countdown(b.expires - s.now)}</b>
                  ) : (
                    <button
                      className="soft"
                      onClick={() => {
                        if (confirm(`Release this ${b.state} space?`))
                          act("release", String(b.id));
                      }}
                    >
                      Release
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function DriverDashboard({ s, act }: { s: Snapshot; act: Action }) {
  const [page, set] = useState("Parking");
  return (
    <>
      <div className="between">
        <div className="switch">
          {["Parking", "My passes"].map((p) => (
            <button
              key={p}
              className={p === page ? "on" : ""}
              onClick={() => set(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <LotPicker />
      </div>
      {page === "Parking" ? (
        <Driver s={s} act={act} />
      ) : (
        <section className="panel stack">
          <h1>My passes</h1>
          <p>
            {s.profile
              ? "Signed in as " + s.profile.name
              : "Guest history is linked to this browser."}
          </p>
          {s.booking && (
            <button onClick={() => set("Parking")}>
              <Ticket />
              View active pass #{s.booking.id}
            </button>
          )}
          {!s.history.length && <p>No reservations yet for this lot.</p>}
          {s.history.map((h) => (
            <div key={h.id} className="item between">
              <b>
                #{h.id} · {h.bay || "Queue"}
              </b>
              <span>{new Date(h.created * 1000).toLocaleString()}</span>
              <strong>{h.state}</strong>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

export default function Local() {
  return route === "/" &&
    new URLSearchParams(location.search).has("library") ? (
    <>
      <header>
        <div className="bar">
          <Brand />
        </div>
      </header>
      <main>
        <Library />
      </main>
    </>
  ) : (
    <Dashboards />
  );
}
function Dashboards() {
  const [s, show] = useState<Snapshot>();
  useEffect(() => {
    document.documentElement.classList.toggle(
      "reduce",
      localStorage.getItem("motion") === "reduced",
    );
  }, []);
  const [account, open] = useState(false);
  const [err, error] = useState("");
  const seq = useRef(0);
  async function refresh() {
    const id = ++seq.current;
    try {
      const data = await api(
        "state?lot=" + lot + "&display=" + display,
        undefined,
        AbortSignal.timeout(location.protocol === "https:" ? 15000 : 3500),
      );
      if (id === seq.current) show(data);
    } catch {
      if (id === seq.current) show(undefined);
    }
  }
  useEffect(() => {
    document.title =
      "EcoPark Vision · " +
      (display
        ? "Entrance"
        : route === "/staff"
          ? "Attendant desk"
          : admin
            ? "Operations"
            : route === "/"
              ? "Dashboards"
              : "Find a space");
    let stop = false;
    async function loop() {
      if (stop) return;
      if (!document.hidden) await refresh();
      if (!stop) setTimeout(loop, hosted ? 2500 : 850);
    }
    loop();
    return () => {
      stop = true;
    };
  }, []);
  const act: Action = async (action, value = "", extra = {}) => {
    error("");
    try {
      await api("action", { action, value, lot, ...extra });
      await refresh();
      return true;
    } catch (e) {
      error((e as Error).message);
      return false;
    }
  };
  if (!s)
    return (
      <main className="empty">
        <Brand />
        <h2>Connecting to the parking service…</h2>
        <p>Directions are unavailable until the connection is restored.</p>
      </main>
    );
  if (display) return <Entrance s={s} />;
  const authorized =
    !admin || s.role === "admin" || (route === "/staff" && s.role === "staff");
  return (
    <>
      <header>
        <div className="bar">
          <Brand />
          <div className="row links">
            {route !== "/" && <a href={link("/")}>All dashboards</a>}
            <b className="roleTitle">
              {
                {
                  "/": "Parking hub",
                  "/driver": "Driver dashboard",
                  "/staff": "Attendant desk",
                  "/admin": "Administration",
                }[route]
              }
            </b>
          </div>
          <button className="soft" onClick={() => open(!account)}>
            <UserRound />
            {s.profile?.name || "Sign in"}
          </button>
        </div>
      </header>
      <main>
        {err && (
          <button className="error" role="alert" onClick={() => error("")}>
            {err} <X />
          </button>
        )}
        {account && (
          <div className="modal">
            <Account s={s} act={act} close={() => open(false)} />
          </div>
        )}
        {!authorized ? (
          <div className="signIn">
            <div>
              <small>RESTRICTED ACCESS</small>
              <h1>
                {route === "/staff" ? "Attendant desk" : "Administration"}
              </h1>
              <p>
                {route === "/staff"
                  ? "Sign in with a staff or admin account to check in drivers."
                  : "Only the lot administrator can manage cameras and settings."}
              </p>
              {s.role === "staff" && (
                <a className="button" href={link("/staff")}>
                  Go to attendant desk
                </a>
              )}
            </div>
            {s.profile ? (
              <section className="panel stack">
                <h2>This account has no access</h2>
                <p>Signed in as {s.profile.email}</p>
                <button onClick={() => act("logout")}>Switch account</button>
              </section>
            ) : (
              <Account
                s={s}
                act={act}
                close={() => location.assign(link("/"))}
              />
            )}
          </div>
        ) : route === "/admin" ? (
          <Admin s={s} act={act} />
        ) : route === "/staff" ? (
          <Attendant s={s} act={act} />
        ) : route === "/driver" ? (
          <DriverDashboard s={s} act={act} />
        ) : (
          <Home s={s} />
        )}
      </main>
    </>
  );
}
