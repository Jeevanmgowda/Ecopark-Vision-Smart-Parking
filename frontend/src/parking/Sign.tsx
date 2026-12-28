import { CloudOff } from "lucide-react";
import { Occupancy } from "../ui/Bits";
import type { Snapshot } from "./types";

/** Availability, drawn like the guide sign outside a car park. */
export function Sign({ s, place }: { s: Snapshot; place: string }) {
  const count = (state: string) =>
    s.bays.filter((b) => b.state === state).length;
  const held = count("held"),
    other = s.bays.length - s.free.length - s.used - held;
  const tone = !s.fresh ? " off" : s.free.length ? "" : " full";
  return (
    <div className={"sign" + tone}>
      <div className="sign-face">
        {s.fresh ? (
          <strong>{s.free.length}</strong>
        ) : (
          <CloudOff aria-hidden="true" />
        )}
        <div>
          <b>
            {!s.fresh
              ? "No fresh data"
              : s.free.length
                ? s.free.length === 1
                  ? "space available"
                  : "spaces available"
                : "Lot full"}
          </b>
          <span>{place}</span>
        </div>
      </div>
      {s.fresh && !!s.bays.length && (
        <>
          <Occupancy occupied={s.used} held={held} total={s.bays.length} />
          <ul>
            <li>
              <i className="key occupied" />
              {s.used} occupied
            </li>
            <li>
              <i className="key held" />
              {held} reserved
            </li>
            {other > 0 && (
              <li>
                <i className="key" />
                {other} changing or restricted
              </li>
            )}
            <li className="end">
              {Math.round((100 * s.used) / s.bays.length)}% of {s.bays.length}{" "}
              in use
            </li>
          </ul>
        </>
      )}
    </div>
  );
}
