import { useState } from "react";
import {
  CircleAlert,
  CircleCheckBig,
  History,
  Search,
  Ticket,
  WifiOff,
} from "lucide-react";
import { EmptyState, StatusBadge, stateName } from "../../ui/Bits";
import { Button } from "../../ui/Button";
import { ask, toast } from "../../ui/messages";
import { clock, countdown } from "../api";
import Scanner from "../Scanner";
import type { Action, Attempt, Pass, Snapshot } from "../types";

const late = (p: Pass, s: Snapshot) =>
  p.state === "checked" && s.now - p.checked > s.config.noShow * 60;
// eslint-disable-next-line react/only-export-components
export const flagged = (p: Pass, s: Snapshot) =>
  ["conflict", "waiting", "offer"].includes(p.state) || late(p, s);

/** Everyone who holds a pass now. */
export function Reservations({
  s,
  act,
  title = "Active reservations",
}: {
  s: Snapshot;
  act: Action;
  title?: string;
}) {
  const [query, search] = useState("");
  const [only, filter] = useState("all");
  const kinds: Record<string, (p: Pass) => boolean> = {
    all: () => true,
    due: (p) => !p.checked,
    here: (p) => !!p.checked,
    flagged: (p) => flagged(p, s),
  };
  const count = (k: string) => s.active.filter(kinds[k]).length;
  const list = s.active.filter(
    (b) =>
      kinds[only](b) &&
      `#${b.id} ${b.bay || "queue"}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="card stack">
      <h2>{title}</h2>
      <div className="filters">
        <label className="search">
          <Search aria-hidden="true" />
          <span className="sr-only">Find a bay or pass number</span>
          <input
            className="input"
            type="search"
            placeholder="Find a bay or pass number"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select
          className="select"
          aria-label="Show"
          value={only}
          onChange={(e) => filter(e.target.value)}
        >
          <option value="all">All passes ({count("all")})</option>
          <option value="due">Expected ({count("due")})</option>
          <option value="here">Checked in or parked ({count("here")})</option>
          <option value="flagged">Needs attention ({count("flagged")})</option>
        </select>
      </div>
      {!list.length ? (
        <EmptyState
          icon={Ticket}
          title={
            !s.active.length
              ? "No active reservations"
              : only === "flagged" && !query
                ? "Nothing needs attention"
                : "No matching passes"
          }
        >
          <p>New reservations appear here automatically.</p>
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="tbl records">
            <thead>
              <tr>
                <th scope="col">Bay</th>
                <th scope="col">Status</th>
                <th scope="col">Pass</th>
                <th scope="col">Time</th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id}>
                  <td>
                    <strong className="bayid">{b.bay || "Queue"}</strong>
                  </td>
                  <td>
                    <StatusBadge state={b.state} />
                    {late(b, s) && (
                      <span className="badge occupied late">
                        <CircleAlert aria-hidden="true" />
                        Possible no-show
                      </span>
                    )}
                  </td>
                  <td data-label="Pass">#{b.id}</td>
                  <td>
                    {b.checked
                      ? "In since " + clock(b.checked)
                      : countdown(b.expires - s.now) + " left"}
                  </td>
                  <td className={"right" + (b.checked ? "" : " none")}>
                    {!!b.checked && (
                      <Button
                        variant="ghost"
                        onClick={async () => {
                          if (
                            (await ask({
                              title: `Release ${b.bay}?`,
                              body: `This ends pass #${b.id} and opens the space to other drivers.`,
                              action: "Release space",
                              danger: true,
                            })) &&
                            (await act("release", String(b.id)))
                          )
                            toast(`${b.bay} released.`);
                        }}
                      >
                        Release
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Activity({ s, limit = 40 }: { s: Snapshot; limit?: number }) {
  return (
    <section className="card stack">
      <h2>Activity</h2>
      {!s.events.length ? (
        <EmptyState icon={History} title="No activity yet">
          <p>Reservations, arrivals and departures are logged here.</p>
        </EmptyState>
      ) : (
        <ol className="log" tabIndex={0} aria-label="Activity log">
          {s.events.slice(0, limit).map((e, i) => {
            const [bay, ...rest] = e.note.split(" · ");
            return (
              <li key={s.events.length - i + e.note + e.ts}>
                <time>{clock(e.ts)}</time>
                <span>
                  {rest.length ? (
                    <>
                      <b>{bay}</b>{" "}
                      {rest.length > 1 && `for ${rest[0]} `}
                      {(stateName(rest.at(-1)!)).toLowerCase()}
                    </>
                  ) : (
                    e.note
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

type Check = {
  key: number;
  at: number;
  tone: "good" | "bad" | "lost";
  title: string;
  text: string;
};

function outcome(r: Awaited<ReturnType<Attempt>>, before: Pass[]) {
  if (r.ok) {
    const was = new Map(before.map((b) => [b.id, b.checked]));
    const b = r.data?.active?.find((x) => x.checked && !was.get(x.id));
    return {
      tone: "good" as const,
      title: b ? `Valid. Send them to ${b.bay}` : "Valid pass",
      text: b ? `Pass #${b.id} is checked in.` : "The driver is checked in.",
    };
  }
  if (!r.status)
    return {
      tone: "lost" as const,
      title: "Not checked",
      text: "The parking service did not answer. Check the connection, then scan again.",
    };
  const m = r.message;
  return {
    tone: "bad" as const,
    title: /already used/i.test(m)
      ? "Already used"
      : /expired/i.test(m)
        ? "Expired pass"
        : /another lot/i.test(m)
          ? "Wrong lot"
          : /is (completed|cancelled)/i.test(m)
            ? "Pass no longer active"
            : r.status === 409 || r.status === 404 || /not an EcoPark|No matching/i.test(m)
              ? "Not a valid pass"
              : "Not accepted",
    text: m,
  };
}

/** Scan or type a pass, then show a result that is legible at arm's length. */
export function Verifier({ s, attempt }: { s: Snapshot; attempt: Attempt }) {
  const [log, add] = useState<Check[]>([]);
  const [checking, wait] = useState(false);
  const last = log[0];
  const Icon =
    last?.tone === "good" ? CircleCheckBig : last?.tone === "lost" ? WifiOff : CircleAlert;
  return (
    <section className="card stack verifier">
      <div>
        <h2>Verify a pass</h2>
        <p className="muted">
          Scan the QR on the driver’s phone, or type the code shown under it.
        </p>
      </div>
      {!s.fresh && (
        <p className="notice" role="status">
          No fresh camera data. Check-in resumes when the feed returns.
        </p>
      )}
      <div aria-live="assertive">
        {checking ? (
          <div className="verdict wait">
            <strong>Checking the pass…</strong>
          </div>
        ) : (
          last && (
            <div className={"verdict " + last.tone} key={last.key}>
              <Icon aria-hidden="true" />
              <div>
                <strong>{last.title}</strong>
                <p>{last.text}</p>
              </div>
            </div>
          )
        )}
      </div>
      <Scanner
        staff
        submit={async (v) => {
          wait(true);
          const r = await attempt("redeem", v);
          wait(false);
          add((old) => [
            { key: Date.now(), at: Date.now() / 1000, ...outcome(r, s.active) },
            ...old.slice(0, 5),
          ]);
        }}
      />
      {log.length > 1 && (
        <div className="stack tight">
          <h3>Earlier checks</h3>
          <ul className="checks">
            {log.slice(1).map((c) => (
              <li key={c.key}>
                {c.tone === "good" ? (
                  <CircleCheckBig className="ok" aria-hidden="true" />
                ) : (
                  <CircleAlert className="no" aria-hidden="true" />
                )}
                <span className="grow">{c.title}</span>
                <time>{clock(c.at)}</time>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
