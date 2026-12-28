import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clockwise, convex, snap, type Point, type Shape } from "./geometry";
import BayDatasets from "./BayDatasets";
import "./studio.css";

/** How a dashboard reaches its own API. Paths are relative to its /bays routes. */
export type BayClient = {
  call: (path: string, body?: object) => Promise<any>;
  /** URL usable in <img> or a download link; may need fetching with credentials first. */
  file: (path: string) => Promise<string>;
  /** Single-frame detection, for hosts without background jobs. */
  quick: () => Promise<Shape[]>;
  save: (shapes: Shape[]) => Promise<unknown>;
};
type Live = Shape & { status: string; prob: number | null };
type Job = {
  id: string;
  state: string;
  progress: number;
  message: string;
  error: string | null;
  result: any;
};
type Box = { x: number; y: number; w: number; h: number };
const FILTERS = ["All bays", "Available", "Occupied", "Uncertain", "Requires review"] as const;
const TYPES = { standard: "Standard", accessible: "Accessible", ev: "EV charging", reserved: "Reserved" };
const percent = (x: number) => Math.round(x * 100) + "%";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function download(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
}

/** Starts a background job, reports its progress and returns the finished job. */
export async function follow(client: BayClient, path: string, body: object, tell: (job: Job | null) => void): Promise<Job> {
  let job: Job = await client.call(path, body);
  tell(job);
  while (job.state === "queued" || job.state === "running") {
    await wait(500);
    job = await client.call("/jobs/" + job.id);
    tell(job);
  }
  tell(null);
  if (job.state === "failed") throw Error(job.error || "Processing failed.");
  return job;
}

export function Progress({ job, client }: { job: Job | null; client: BayClient }) {
  if (!job) return null;
  return (
    <div className="bs-progress" role="status">
      <progress max={1} value={job.progress} aria-label="Progress" />
      <span>{job.message}</span>
      <button className="soft btn btn-ghost" onClick={() => client.call(`/jobs/${job.id}/cancel`, {})}>
        Cancel
      </button>
    </div>
  );
}

export default function BayStudio({
  client,
  image,
  size: [W, H],
  saved,
  autoDetect = false,
  onSaved,
  onClose,
  extra,
  overlay,
  onPlace,
}: {
  client: BayClient;
  image: string;
  size: number[];
  saved: Shape[];
  autoDetect?: boolean;
  onSaved?: () => void;
  onClose: () => void;
  extra?: React.ReactNode;
  overlay?: React.ReactNode;
  /** When set, the next click on the picture goes here instead of the bays. */
  onPlace?: (p: Point) => void;
}) {
  const [shapes, set] = useState<Shape[]>(saved);
  const [past, setPast] = useState<Shape[][]>([]);
  const [future, setFuture] = useState<Shape[][]>([]);
  const [chosen, choose] = useState<string | null>(null);
  const [points, mark] = useState<Point[] | null>(null);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [paint, setPaint] = useState<{ markings: number[][]; junctions: number[][] } | null>(null);
  const [show, toggle] = useState({ lines: false, corners: false, confidence: false, cutouts: true, snap: true });
  const [crops, setCrops] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All bays");
  const [job, tell] = useState<Job | null>(null);
  const [note, say] = useState("");
  const [view, setView] = useState<Box>({ x: 0, y: 0, w: W, h: H });
  const [name, rename] = useState("");
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: "corner" | "bay" | "pan"; corner: number; from: Point; start: Shape[]; box: Box; moved: boolean } | null>(null);
  const cards = useRef<Record<string, HTMLElement | null>>({});
  const current = useRef(shapes);
  current.current = shapes;
  const zoom = W / view.w;
  const dirty = shapes !== saved;
  const bay = shapes.find((s) => s.id === chosen);

  /** One undoable step. */
  const change = useCallback((next: Shape[], before = current.current) => {
    setPast((p) => [...p.slice(-99), before]);
    setFuture([]);
    set(next);
  }, []);
  const undo = () => {
    if (points) return mark(points.length > 1 ? points.slice(0, -1) : null);
    if (!past.length) return;
    setFuture([shapes, ...future]);
    set(past[past.length - 1]);
    setPast(past.slice(0, -1));
  };
  const redo = () => {
    if (!future.length) return;
    setPast([...past, shapes]);
    set(future[0]);
    setFuture(future.slice(1));
  };
  const pick = useCallback((id: string | null) => {
    choose(id);
    rename(id ?? "");
    // Scroll the card list only: scrolling the page would move the bay from under the pointer.
    const card = id && cards.current[id];
    const list = card && card.parentElement;
    if (card && list) {
      const gap = card.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (gap < 0 || gap + card.offsetHeight > list.clientHeight) list.scrollTop += gap;
    }
  }, []);
  const edit = (id: string, patch: Partial<Shape>) => change(shapes.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const run = async (work: () => Promise<unknown>) => {
    say("");
    try {
      await work();
    } catch (e) {
      say((e as Error).message);
    }
  };

  const needPaint = useCallback(async () => {
    if (!paint) setPaint(await client.call("/markings"));
  }, [client, paint]);

  const detect = () =>
    run(async () => {
      let found: Shape[];
      try {
        const done = await follow(client, "/calibrate", {}, tell);
        if (done.state === "cancelled") return say("Detection cancelled. The bays are unchanged.");
        found = done.result.slots;
        setPaint({ markings: done.result.markings, junctions: done.result.junctions });
      } catch (e) {
        if (!/desktop app/.test((e as Error).message)) throw e;
        found = (await client.quick()).map((s) => ({ ...s, type: s.type ?? "standard", approved: !s.review }));
      }
      if (!found.length)
        return say("No painted bays were found with enough evidence. Add bays by hand, or try a clearer recording.");
      change(found);
      pick(null);
      const doubtful = found.filter((s) => !s.approved).length;
      say(`${found.length} bays found. ${doubtful ? doubtful + " need review (orange)." : "Check the outlines, then save."}`);
    });

  const start = useRef(detect);
  start.current = detect;
  useEffect(() => {
    if (autoDetect) start.current();
  }, [autoDetect]);

  // Live status and cutouts. The next request waits for the last one, so slow links never pile up.
  useEffect(() => {
    let on = true;
    (async () => {
      while (on) {
        if (!document.hidden)
          try {
            const r = await client.call("");
            if (on && r?.slots) setLive(Object.fromEntries(r.slots.map((s: Live) => [s.id, s])));
          } catch {
            /* the camera may be reconnecting */
          }
        await wait(3000);
      }
    })();
    return () => {
      on = false;
    };
  }, [client]);
  const checked = useMemo(() => shapes.filter((s) => convex(s.poly)), [shapes]);
  useEffect(() => {
    if (!show.cutouts || !checked.length) return;
    let on = true;
    const load = async () => {
      if (drag.current) return;
      try {
        const rows = await client.call("/crops", { bays: checked, size: 200 });
        if (on && Array.isArray(rows)) setCrops(Object.fromEntries(rows.map((r: { id: string; image: string }) => [r.id, r.image])));
      } catch {
        /* keep the last cutouts */
      }
    };
    const soon = setTimeout(load, 350);
    const often = setInterval(load, 5000);
    return () => {
      on = false;
      clearTimeout(soon);
      clearInterval(often);
    };
  }, [client, checked, show.cutouts]);

  // The screen matrix already contains letterboxing, zoom, page scaling and device pixels.
  const at = (e: { clientX: number; clientY: number }): Point => {
    const m = svg.current?.getScreenCTM?.();
    if (!m) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return [Math.min(W, Math.max(0, p.x)), Math.min(H, Math.max(0, p.y))];
  };
  const settle = (p: Point): Point => {
    const q = show.snap && paint ? snap(p, paint.markings, paint.junctions, (0.014 * W) / zoom) : p;
    return [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10];
  };
  const scale = useCallback(
    (k: number, about?: Point) =>
      setView((v) => {
        const w = Math.min(W, Math.max(W / 12, v.w / k));
        const h = (w * H) / W;
        const [cx, cy] = about ?? [v.x + v.w / 2, v.y + v.h / 2];
        const x = cx - ((cx - v.x) * w) / v.w;
        const y = cy - ((cy - v.y) * h) / v.h;
        return { w, h, x: Math.min(W - w, Math.max(0, x)), y: Math.min(H - h, Math.max(0, y)) };
      }),
    [W, H],
  );
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    // React's wheel listener is passive; zooming must stop the page from scrolling.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.shiftKey) return;
      e.preventDefault();
      scale(e.deltaY < 0 ? 1.2 : 1 / 1.2, at(e));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const freshId = () => {
    let n = shapes.length + 1;
    while (shapes.some((b) => b.id === "S" + n)) n++;
    return "S" + n;
  };
  const down = (e: React.PointerEvent, kind: "corner" | "bay" | "pan", id?: string, corner = 0) => {
    if (e.button) return;
    e.stopPropagation();
    if (onPlace) return onPlace(at(e));
    if (points) {
      const next = [...points, settle(at(e))];
      if (next.length < 4) return mark(next);
      const poly = clockwise(next);
      if (!convex(poly)) {
        mark(null);
        return say("Those four corners do not enclose a bay. Try again.");
      }
      const s: Shape = { id: freshId(), type: "standard", poly, approved: true, confidence: null, inferred: [] };
      change([...shapes, s]);
      mark(null);
      return pick(s.id);
    }
    if (id) pick(id);
    if (e.pointerId !== undefined) svg.current?.setPointerCapture?.(e.pointerId);
    drag.current = { kind, corner, from: kind === "pan" ? [e.clientX, e.clientY] : at(e), start: shapes, box: view, moved: false };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === "pan") {
      const r = svg.current!.getBoundingClientRect();
      const x = d.box.x - ((e.clientX - d.from[0]) * d.box.w) / r.width;
      const y = d.box.y - ((e.clientY - d.from[1]) * d.box.h) / r.height;
      d.moved ||= Math.hypot(e.clientX - d.from[0], e.clientY - d.from[1]) > 4;
      return setView({ ...d.box, x: Math.min(W - d.box.w, Math.max(0, x)), y: Math.min(H - d.box.h, Math.max(0, y)) });
    }
    const p = at(e);
    if (!d.moved && Math.hypot(p[0] - d.from[0], p[1] - d.from[1]) < 2 / zoom) return;
    d.moved = true;
    const old = d.start.find((s) => s.id === chosen);
    if (!old) return;
    let poly: number[][];
    if (d.kind === "corner") poly = old.poly.map((q, i) => (i === d.corner ? settle(p) : q));
    else {
      // Keep the whole bay inside the picture.
      const xs = old.poly.map((q) => q[0]);
      const ys = old.poly.map((q) => q[1]);
      const dx = Math.max(-Math.min(...xs), Math.min(W - Math.max(...xs), p[0] - d.from[0]));
      const dy = Math.max(-Math.min(...ys), Math.min(H - Math.max(...ys), p[1] - d.from[1]));
      poly = old.poly.map(([x, y]) => [x + dx, y + dy]);
    }
    set(d.start.map((s) => (s.id === chosen ? { ...s, poly } : s)));
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "pan") {
      if (!d.moved) pick(null);
      return;
    }
    if (!d.moved) return;
    const now = current.current.find((s) => s.id === chosen);
    if (now && !convex(now.poly)) {
      set(d.start);
      return say("Corners cannot cross. The bay went back to where it was.");
    }
    // Moving a bay by hand is a person's decision about it.
    change(current.current.map((s) => (s.id === chosen ? { ...s, approved: true, review: false } : s)), d.start);
  };
  const key = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input,select,textarea")) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") e.shiftKey ? redo() : undo();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") redo();
    else if (e.key === "Escape" && (points || chosen)) {
      e.stopPropagation();
      points ? mark(null) : pick(null);
    } else if (bay && (e.key === "Delete" || e.key === "Backspace")) remove(bay.id);
    else if (bay && step) {
      const k = e.shiftKey ? 10 : 1;
      const poly = bay.poly.map(([x, y]) => [x + step[0] * k, y + step[1] * k]);
      if (poly.every(([x, y]) => x >= 0 && y >= 0 && x <= W && y <= H)) edit(bay.id, { poly });
    } else return;
    e.preventDefault();
  };
  const remove = (id: string) => {
    change(shapes.filter((s) => s.id !== id));
    pick(null);
  };
  const applyName = () => {
    if (!bay || name === bay.id) return;
    if (!/^[a-zA-Z0-9_-]{1,24}$/.test(name)) return say("Use up to 24 letters, digits, - or _ for a bay ID.");
    if (shapes.some((s) => s.id === name)) return say(`Another bay is already called ${name}.`);
    edit(bay.id, { id: name });
    choose(name);
  };
  const save = () =>
    run(async () => {
      const bad = shapes.find((s) => !convex(s.poly));
      if (bad) return say(`Bay ${bad.id} is not a valid outline.`);
      await client.save(shapes);
      say(`Saved ${shapes.length} bays.`);
      onSaved?.();
    });

  // The engine reports on the saved outlines. An edited or newly detected bay may reuse an ID, so the
  // reading only counts when it is for the same place.
  const reading = (s: Shape) => {
    const now = live[s.id];
    return now?.poly?.every((p, i) => Math.hypot(p[0] - s.poly[i][0], p[1] - s.poly[i][1]) < 0.004 * W) ? now : undefined;
  };
  const status = (s: Shape) => reading(s)?.status ?? "uncertain";
  const look = (s: Shape) => (s.id === chosen ? "chosen" : s.approved === false ? "review" : status(s));
  const listed = shapes.filter(
    (s) => filter === "All bays" || (filter === "Requires review" ? s.approved === false : s.approved !== false && status(s) === filter.toLowerCase()),
  );
  const waiting = shapes.filter((s) => s.approved === false).length;
  const r = (0.006 * W) / zoom;
  const box = (k: keyof typeof show, text: string) => (
    <label className="bs-check">
      <input
        type="checkbox"
        checked={show[k]}
        onChange={(e) => {
          toggle({ ...show, [k]: e.target.checked });
          if (e.target.checked && k !== "confidence" && k !== "cutouts") run(needPaint);
        }}
      />
      {text}
    </label>
  );

  return (
    <div className="bs" onKeyDown={key}>
      <div className="bs-tools">
        <button className="btn" disabled={!!job} onClick={detect}>
          {shapes.length ? "Recalibrate" : "Auto-detect parking bays"}
        </button>
        <button className="btn btn-ghost soft" aria-pressed={!!points} onClick={() => mark(points ? null : [])}>
          {points ? "Stop adding" : "Add missing bay"}
        </button>
        <button className="btn btn-ghost soft" disabled={!bay} onClick={() => bay && remove(bay.id)}>
          Delete bay
        </button>
        <button className="btn btn-ghost soft" disabled={!past.length && !points} onClick={undo}>
          Undo
        </button>
        <button className="btn btn-ghost soft" disabled={!future.length} onClick={redo}>
          Redo
        </button>
        <button className="btn btn-ghost soft" onClick={() => shapes.length && change([])}>
          Clear
        </button>
        <button className="btn btn-ghost soft" disabled={!dirty} onClick={() => change(saved)} title="Return to the last saved layout">
          Reset calibration
        </button>
        {extra}
        <span className="bs-space" />
        <button className="btn" disabled={!shapes.length || !!job} onClick={save}>
          Save layout
        </button>
        <button className="btn btn-ghost soft" onClick={onClose}>
          {dirty ? "Close without saving" : "Start detection"}
        </button>
      </div>
      <div className="bs-tools">
        {box("lines", "Parking markings")}
        {box("corners", "Detected corners")}
        {box("confidence", "Confidence scores")}
        {box("cutouts", "Individual cutouts")}
        {box("snap", "Snap to markings")}
        <span className="bs-space" />
        <span role="group" aria-label="Zoom" className="bs-zoom">
          <button className="btn btn-ghost soft" aria-label="Zoom out" onClick={() => scale(1 / 1.4)}>
            −
          </button>
          <button className="btn btn-ghost soft" onClick={() => setView({ x: 0, y: 0, w: W, h: H })}>
            {percent(zoom)}
          </button>
          <button className="btn btn-ghost soft" aria-label="Zoom in" onClick={() => scale(1.4)}>
            +
          </button>
        </span>
      </div>
      <Progress job={job} client={client} />
      <p className="bs-note" role="status">
        {note || (points ? `Click four corners of the bay (${points.length} of 4).` : "Drag corners or whole bays. Ctrl + wheel zooms, dragging the background pans.")}
        {" · "}
        {shapes.length} bays{waiting ? `, ${waiting} need review` : ""}
      </p>
      <div className={"bs-main" + (show.cutouts ? " split" : "")}>
        <div className="bs-stage">
          <svg
            ref={svg}
            className={"bs-svg" + (points || onPlace ? " adding" : "")}
            viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
            role="application"
            aria-label="Parking picture with bay outlines"
            tabIndex={0}
            onPointerDown={(e) => down(e, "pan")}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          >
            <image href={image} width={W} height={H} preserveAspectRatio="none" />
            {shapes.map((s) => (
              <g key={s.id} className={"bs-bay " + look(s)}>
                <polygon points={s.poly.join(" ")} onPointerDown={(e) => down(e, "bay", s.id)} />
                <text
                  x={s.poly.reduce((a, p) => a + p[0], 0) / 4}
                  y={s.poly.reduce((a, p) => a + p[1], 0) / 4}
                  fontSize={(0.012 * W) / Math.sqrt(zoom)}
                >
                  {s.id}
                  {show.confidence && s.confidence != null ? " " + percent(s.confidence) : ""}
                </text>
              </g>
            ))}
            {show.lines && paint?.markings.map(([a, b, c, d], i) => <line key={i} className="bs-line" x1={a} y1={b} x2={c} y2={d} />)}
            {show.corners && paint?.junctions.map(([x, y], i) => <circle key={i} className="bs-corner" cx={x} cy={y} r={r * 0.6} />)}
            {bay?.poly.map(([x, y], i) => (
              <circle key={i} className="bs-handle" cx={x} cy={y} r={r * 1.3} onPointerDown={(e) => down(e, "corner", bay.id, i)} />
            ))}
            {points?.map(([x, y], i) => <circle key={i} className="bs-point" cx={x} cy={y} r={r} />)}
            {overlay}
          </svg>
          <div className="bs-legend">
            {[["available", "Available"], ["occupied", "Occupied"], ["uncertain", "Uncertain"], ["chosen", "Selected"], ["review", "Needs review"]].map(([k, t]) => (
              <span key={k}>
                <i className={k} />
                {t}
              </span>
            ))}
          </div>
          {bay && (
            <div className="bs-tools bs-detail">
              <label>
                Bay ID
                <input value={name} maxLength={24} onChange={(e) => rename(e.target.value)} onBlur={applyName} onKeyDown={(e) => e.key === "Enter" && applyName()} />
              </label>
              <label>
                Type
                <select value={bay.type} onChange={(e) => edit(bay.id, { type: e.target.value })}>
                  {Object.entries(TYPES).map(([k, t]) => (
                    <option key={k} value={k}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <span>
                {bay.confidence == null ? "Drawn by hand" : `Calibration ${percent(bay.confidence)}`}
                {bay.inferred?.length ? ` · ${bay.inferred.join(" and ")} line hidden, position inferred` : ""}
              </span>
              {bay.approved === false && (
                <>
                  <button className="btn" onClick={() => edit(bay.id, { approved: true })}>
                    Approve
                  </button>
                  <button className="btn btn-ghost soft" onClick={() => remove(bay.id)}>
                    Reject
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {show.cutouts && (
          <section className="bs-cutouts" aria-label="Parking Bay Cutouts">
            <h3>Parking Bay Cutouts</h3>
            <div className="bs-tools">
              <select aria-label="Show bays" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
                {FILTERS.map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
              {!!waiting && (
                <button className="btn btn-ghost soft" onClick={() => change(shapes.map((s) => ({ ...s, approved: true })))}>
                  Approve all ({waiting})
                </button>
              )}
            </div>
            <div className="bs-grid">
              {listed.map((s) => (
                <article key={s.id} ref={(el) => void (cards.current[s.id] = el)} className={"bs-card " + look(s)}>
                  <button className="bs-pic" onClick={() => pick(s.id)} aria-label={"Show bay " + s.id + " on the picture"}>
                    {crops[s.id] ? <img src={crops[s.id]} alt={"Cutout of bay " + s.id} /> : <span>…</span>}
                  </button>
                  <b>{s.id}</b>
                  <small>
                    {reading(s) ? status(s) : "Save to classify"}
                    {reading(s)?.prob != null ? " · " + percent(Math.max(reading(s)!.prob!, 1 - reading(s)!.prob!)) : ""}
                  </small>
                  <small>{s.confidence == null ? "Drawn by hand" : "Calibration " + percent(s.confidence)}</small>
                  <small>{s.approved === false ? "Needs review" : "Approved"}</small>
                  <div>
                    <button className="btn btn-ghost soft" onClick={() => (pick(s.id), svg.current?.focus())}>
                      Edit
                    </button>
                    <button
                      className="btn btn-ghost soft"
                      disabled={!crops[s.id]}
                      onClick={() =>
                        // The saved bay downloads at source quality; an unsaved edit downloads its preview.
                        run(async () => download(reading(s) ? await client.file(`/crop/${s.id}`) : crops[s.id], `${s.id}.${reading(s) ? "png" : "jpg"}`))
                      }
                    >
                      Download
                    </button>
                  </div>
                </article>
              ))}
              {!listed.length && <p>{shapes.length ? "No bays in this group." : "Detect or draw bays to see their cutouts."}</p>}
            </div>
          </section>
        )}
      </div>
      <BayDatasets client={client} ready={!dirty && shapes.some((s) => s.approved !== false)} />
    </div>
  );
}
