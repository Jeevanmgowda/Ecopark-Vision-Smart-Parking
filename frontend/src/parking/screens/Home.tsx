import {
  ArrowRight,
  CarFront,
  Images,
  Monitor,
  ScanLine,
  SlidersHorizontal,
} from "lucide-react";
import { link, lot, lots } from "../api";
import { MapPreview } from "../ParkingMap";
import { Sign } from "../Sign";
import type { Snapshot } from "../types";

const desks = [
  {
    path: "/admin",
    title: "Administrator",
    icon: SlidersHorizontal,
    copy: "Monitor occupancy, manage cameras and review reports.",
  },
  {
    path: "/staff",
    title: "Attendant",
    icon: ScanLine,
    copy: "Verify passes and manage arrivals.",
  },
  {
    path: "/display",
    title: "Entrance display",
    icon: Monitor,
    copy: "Show availability and the gate code on a screen.",
  },
];

export default function Home({ s }: { s: Snapshot }) {
  const place =
    s.config.name === "EcoPark Vision" ? s.source?.title || lots[lot] : s.config.name;
  return (
    <main className="page home">
      <section className="intro">
        <h1>Smarter parking. Less searching.</h1>
        <p className="lede">
          Find available spaces, manage parking operations, and monitor
          occupancy in real time.
        </p>
        <a className="role lead" href={link("/driver")}>
          <CarFront aria-hidden="true" />
          <span>
            <strong>{s.booking ? "View my pass" : "Find parking"}</strong>
            <small>
              {s.booking
                ? `Your reservation for ${s.booking.bay || "a space"} is active.`
                : "For drivers. Pick a space, reserve it and check in."}
            </small>
          </span>
          <ArrowRight aria-hidden="true" />
        </a>
        {!s.profile && (
          <p className="driver-signin">
            Have a driver account?{" "}
            <a className="link" href={link("/driver/login")}>
              Sign in
            </a>
          </p>
        )}
        <nav className="roles" aria-label="Other dashboards">
          {desks.map(({ path, title, icon: Icon, copy }) => (
            <a key={path} className="role" href={link(path)}>
              <Icon aria-hidden="true" />
              <span>
                <strong>{title}</strong>
                <small>{copy}</small>
              </span>
              <ArrowRight aria-hidden="true" />
            </a>
          ))}
          <a className="role" href="/?library=1">
            <Images aria-hidden="true" />
            <span>
              <strong>Recordings and datasets</strong>
              <small>Browse the footage and photos behind the detector.</small>
            </span>
            <ArrowRight aria-hidden="true" />
          </a>
        </nav>
      </section>
      <section className="preview" aria-label={"Availability at " + place}>
        <Sign s={s} place={place} />
        {s.bays.length ? (
          <MapPreview bays={s.bays} guide={s.fresh ? s.free[0] : undefined} />
        ) : (
          <p className="muted">
            Choose another lot above, or start a camera as an administrator.
          </p>
        )}
      </section>
    </main>
  );
}
