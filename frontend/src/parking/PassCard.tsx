import { useState, type ReactNode } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Clock3, Maximize2 } from "lucide-react";
import { StatusBadge } from "../ui/Bits";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { ask, toast } from "../ui/messages";
import { countdown, lot, lots } from "./api";
import Scanner from "./Scanner";
import type { Action, Pass, Snapshot } from "./types";

/** Always black on white with a full quiet zone, whatever the theme. */
export function Code({ value, size }: { value: string; size: number }) {
  return (
    <QRCodeSVG
      className="qr"
      value={value}
      size={size}
      marginSize={4}
      bgColor="#ffffff"
      fgColor="#0a1a22"
      title="Pass QR code"
    />
  );
}

export default function PassCard({
  s,
  pass: b,
  act,
  code,
  children,
}: {
  s: Snapshot;
  pass: Pass;
  act: Action;
  code: string;
  children?: ReactNode;
}) {
  const [confirmed, confirm] = useState(false);
  const [large, enlarge] = useState(false);
  const [plain, reveal] = useState(false);
  const left = b.expires - s.now;
  const usable = b.state === "held" || (b.state === "conflict" && confirmed);
  return (
    <section className="ticket" tabIndex={-1} aria-label={"Parking pass " + b.id}>
      <header>
        <div>
          <span>{s.source?.title || lots[lot]}</span>
          <strong className="bayid">{b.bay || "Queue"}</strong>
        </div>
        <div className="ticket-side">
          <StatusBadge state={b.state} />
          <small>Pass #{b.id}</small>
        </div>
      </header>
      {!b.checked && (
        <div className={"time" + (left < 60 ? " short" : "")}>
          <Clock3 aria-hidden="true" />
          <span>
            <b className="num">{countdown(left)}</b> left to check in
          </span>
          <i
            aria-hidden="true"
            style={{
              width:
                Math.min(100, Math.max(0, (100 * left) / (b.expires - b.created))) +
                "%",
            }}
          />
        </div>
      )}
      <div className="ticket-body stack">
        {children}
        {b.state === "waiting" && (
          <p>
            You are first in line for the next suitable space until this pass
            expires.
          </p>
        )}
        {b.state === "offer" && (
          <>
            <p>{b.bay} has opened up for you.</p>
            <Button
              className="btn-lg btn-block"
              onClick={() => act("accept", b.bay)}
            >
              Accept {b.bay}
            </Button>
          </>
        )}
        {b.state === "conflict" && !confirmed && (
          <>
            <p>The camera sees a vehicle in {b.bay}. Is it yours?</p>
            <Button className="btn-block" onClick={() => confirm(true)}>
              Yes, check me in
            </Button>
            <Button
              variant="ghost"
              className="btn-block"
              onClick={() => act("replace")}
            >
              No, find another space
            </Button>
          </>
        )}
        {usable && (
          <>
            {code && (
              <Button
                className="btn-lg btn-block"
                onClick={() => act("check", code)}
              >
                Confirm entrance scan
              </Button>
            )}
            <button
              type="button"
              className="qr-button"
              onClick={() => enlarge(true)}
              aria-label="Enlarge the pass QR code"
            >
              <Code value={b.pass} size={184} />
              <span>
                <Maximize2 aria-hidden="true" /> Enlarge
              </span>
            </button>
            <p className="hint">
              Show this to the attendant, or scan the QR on the entrance display
              yourself.
            </p>
            <Scanner submit={(v) => act("check", v)} />
          </>
        )}
        {b.state === "checked" && (
          <p>
            You are checked in. The camera confirms the space once you have
            parked.
          </p>
        )}
        {b.state === "parked" && (
          <p>Parking confirmed. The session ends when you drive away.</p>
        )}
        {!b.checked && (
          <Button
            variant="danger"
            className="btn-block"
            onClick={async () => {
              if (
                await ask({
                  title: "Cancel this reservation?",
                  body: b.bay
                    ? `${b.bay} goes back to other drivers straight away.`
                    : "You lose your place in the queue.",
                  action: "Cancel reservation",
                  keep: "Keep it",
                  danger: true,
                })
              )
                if (await act("cancel")) {
                  window.scrollTo({ top: 0 });
                  const bay = b.bay;
                  if (bay)
                    toast("Your reservation has ended.", false, async () => {
                      if (await act("reserve", bay)) toast(`${bay} is reserved for you again.`);
                    });
                }
            }}
          >
            Cancel reservation
          </Button>
        )}
      </div>
      {large && usable && (
        <Dialog title={(b.bay || "Queue") + " pass"} close={() => enlarge(false)}>
          <div className="qr-large">
            <Code value={b.pass} size={360} />
            {plain ? (
              <code>{b.pass}</code>
            ) : (
              <Button variant="ghost" onClick={() => reveal(true)}>
                Show the code as text
              </Button>
            )}
            <small>
              Anyone with this code can check in to your space. Show it only to
              the attendant.
            </small>
          </div>
        </Dialog>
      )}
    </section>
  );
}
