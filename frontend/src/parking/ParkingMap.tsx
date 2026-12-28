import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Camera, List, Map as MapIcon, Maximize, Minus, Plus } from "lucide-react";
import { EmptyState, StatusBadge, stateName } from "../ui/Bits";
import { aisles, layout, neighbour, spines, type Box, type Scene } from "./geometry";
import type { Bay } from "./types";

const turnOf = { up: 0, right: 90, down: 180, left: 270 };

/** A car from above, nose up, centred on 0,0 in a 40 × 72 box. */
function CarTop({ size, turn }: { size: number; turn: number }) {
  return (
    <g transform={`rotate(${turn}) scale(${size})`} className="car">
      <rect x="-17" y="-34" width="34" height="68" rx="11" />
      <path className="glass" d="M-12.5-14q12.5-7 25 0l-2.6 10q-9.9-3-19.8 0z" />
      <path className="glass" d="M-11.5 22q11.5 5 23 0l-2-8q-9.5 2.5-19 0z" />
    </g>
  );
}

const Slot = memo(function Slot({
  box: b,
  state,
  selected,
  mine,
  label,
  tab,
  pick,
}: {
  box: Box;
  state: string;
  selected: boolean;
  mine: boolean;
  label: boolean;
  tab?: 0 | -1;
  pick?: (id: string) => void;
}) {
  const roomy = !!b.open;
  const wide = b.w > b.h;
  const car = state === "occupied";
  const x0 = b.x - b.w / 2,
    y0 = b.y - b.h / 2,
    x1 = b.x + b.w / 2,
    y1 = b.y + b.h / 2;
  // Painted lines on three sides; the fourth is where cars enter.
  const lines = {
    up: `M${x0} ${y0}V${y1}H${x1}V${y0}`,
    down: `M${x0} ${y1}V${y0}H${x1}V${y1}`,
    left: `M${x0} ${y0}H${x1}V${y1}H${x0}`,
    right: `M${x1} ${y0}H${x0}V${y1}H${x1}`,
  };
  const shift = car && roomy ? 1 : 0;
  const font = roomy ? 25 : b.w * 0.37;
  const inset = roomy ? 6 : 1.5;
  return (
    <g
      className={
        "slot " + state + (selected ? " chosen" : "") + (mine ? " mine" : "")
      }
      data-bay={b.id}
      role={pick ? "button" : undefined}
      aria-label={
        pick
          ? `${b.id}, ${mine ? "your space" : stateName(state).toLowerCase()}`
          : undefined
      }
      aria-pressed={pick ? selected : undefined}
      tabIndex={tab}
      onClick={pick && (() => pick(b.id))}
    >
      <title>{`${b.id}: ${stateName(state)}`}</title>
      {b.open && <path className="paint" d={lines[b.open]} />}
      <rect
        className="fill"
        x={x0 + inset}
        y={y0 + inset}
        width={b.w - inset * 2}
        height={b.h - inset * 2}
        rx={roomy ? 9 : 4}
      />
      {car && (
        <g
          transform={
            roomy
              ? wide
                ? `translate(${b.x + 26} ${b.y})`
                : `translate(${b.x} ${b.y + 22})`
              : `translate(${b.x} ${b.y})`
          }
        >
          <CarTop
            size={roomy ? 0.86 : (b.h * 0.8) / 68}
            turn={b.open ? turnOf[b.open] : 0}
          />
        </g>
      )}
      {(roomy || (label && (!car || mine))) && (
        <text
          x={b.x - (wide ? 20 * shift : 0)}
          y={b.y - (wide ? 0 : 26 * shift)}
          dy=".36em"
          fontSize={shift ? (wide ? 16.5 : 18) : font}
        >
          {b.id}
        </text>
      )}
    </g>
  );
});

function Roads({ scene, route }: { scene: Scene; route?: Bay }) {
  const P = scene.road!;
  const line = (...pts: number[][]) =>
    "M" + pts.map(([x, y]) => P(x, y).join(" ")).join("L");
  const arrow = (x: number, y: number, way: "east" | "north") => {
    const [cx, cy] = P(x, y);
    const turn = (way === "east" ? 90 : 0) + (scene.turned ? 90 : 0);
    return (
      <path
        key={x + "," + y}
        className="arrow"
        transform={`translate(${cx} ${cy}) rotate(${turn})`}
        d="M0 13V-9M-7-2L0-10L7-2"
      />
    );
  };
  const [ax, ay] = P(150, 286),
    [bx, by] = P(820, 286);
  const [ix, iy] = P(spines.entry, 545),
    [ox, oy] = P(spines.exit, 40);
  const aisle = route?.aisle && route.aisle * 580;
  const way =
    route &&
    aisle &&
    line(
      [spines.entry, 524],
      [spines.entry, aisle],
      [route.x * 960, aisle],
      [route.x * 960, aisle + (route.y * 580 > aisle ? 44 : -44)],
    );
  return (
    <>
      <rect className="lane" x={0} y={0} width={scene.w} height={scene.h} rx={18} />
      {/* Planted strip between the two back-to-back rows */}
      <path className="planting" d={`M${ax} ${ay}L${bx} ${by}`} />
      {aisles.flatMap((y) => [230, 485, 740].map((x) => arrow(x, y, "east")))}
      {arrow(spines.entry, 310, "north")}
      {arrow(spines.exit, 310, "north")}
      {way && (
        <>
          {/* Covers the road arrows it runs over. */}
          <path className="route-bed" d={way} />
          <path className="route" d={way} />
        </>
      )}
      <g className="gatemark in" transform={`translate(${ix} ${iy})`}>
        <rect x={-33} y={-16} width={66} height={32} rx={8} />
        <text dy=".36em">Entry</text>
      </g>
      <g className="gatemark" transform={`translate(${ox} ${oy})`}>
        <rect x={-28} y={-16} width={56} height={32} rx={8} />
        <text dy=".36em">Exit</text>
      </g>
    </>
  );
}

type View = { k: number; x: number; y: number };

function Canvas({
  bays,
  selected,
  mine,
  pick,
  pickable,
  guide,
  quiet,
  children,
}: {
  children?: ReactNode;
  bays: Bay[];
  selected?: string;
  mine?: string;
  pick?: (id: string) => void;
  pickable: (b: Bay) => boolean;
  guide?: boolean;
  quiet?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [width, resize] = useState(0);
  useEffect(() => {
    const ro = new ResizeObserver((e) => resize(e[0].contentRect.width));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  // Bay states change every second, their places do not.
  const places = bays.map((b) => b.id + b.x + b.y).sort().join();
  const turned = width > 0 && width < 600 && !quiet;
  const scene = useMemo(
    () => layout(bays, turned),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [places, turned],
  );
  const height = Math.max(
    (width * scene.h) / scene.w,
    scene.road || quiet ? 0 : Math.min(width, 380),
  );
  const fit = Math.min(width / scene.w, height / scene.h) || 1;
  // Crowded camera lots open close enough to tap, centred on the suggestion.
  const start = (): View => {
    const target = scene.bays.find((b) => b.id === (mine || selected));
    const px = (scene.bays[0]?.w || 0) * fit;
    const k = !quiet && px > 0 && px < 18 ? Math.min(5, 28 / px) : 1;
    return k > 1 && target
      ? { k, x: target.x, y: target.y }
      : { k: 1, x: scene.x + scene.w / 2, y: scene.y + scene.h / 2 };
  };
  const [view, move] = useState<View>();
  const [key, remember] = useState("");
  const now = places + turned + (width > 0);
  let v = view;
  if (!v || key !== now) {
    v = start();
    remember(now);
    move(v);
  }
  const clamp = (n: View): View => {
    const k = Math.min(6, Math.max(1, n.k));
    const hw = width / (fit * k) / 2,
      hh = height / (fit * k) / 2;
    const hold = (c: number, a: number, size: number, half: number) =>
      half * 2 >= size
        ? a + size / 2
        : Math.min(a + size - half, Math.max(a + half, c));
    return {
      k,
      x: hold(n.x, scene.x, scene.w, hw),
      y: hold(n.y, scene.y, scene.h, hh),
    };
  };
  const shown = clamp(v);
  const scale = fit * shown.k;
  const vw = width / scale || scene.w,
    vh = height / scale || scene.h;
  const zoom = (by: number, at?: [number, number]) =>
    move((old) => {
      const a = clamp(old || shown);
      const k = Math.min(6, Math.max(1, a.k * by));
      if (!at) return clamp({ ...a, k });
      // Keep the point under the fingers where it is.
      const r = a.k / k;
      return clamp({ k, x: at[0] + (a.x - at[0]) * r, y: at[1] + (a.y - at[1]) * r });
    });
  const point = (x: number, y: number): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [
      shown.x - vw / 2 + ((x - r.left) / r.width) * vw,
      shown.y - vh / 2 + ((y - r.top) / r.height) * vh,
    ];
  };

  const live = useRef({ zoom, point });
  live.current = { zoom, point };
  useEffect(() => {
    // Ctrl or a trackpad pinch zooms; a plain wheel keeps scrolling the page.
    const el = svg.current;
    if (!el || quiet) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      live.current.zoom(
        Math.exp(-e.deltaY / 180),
        live.current.point(e.clientX, e.clientY),
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [quiet]);

  const fingers = useRef(new Map<number, [number, number]>());
  const dragged = useRef(false);
  function onMove(e: React.PointerEvent) {
    const held = fingers.current,
      last = held.get(e.pointerId);
    if (!last) return;
    const to: [number, number] = [e.clientX, e.clientY];
    if (held.size === 2) {
      const other = [...held].find(([id]) => id !== e.pointerId)![1];
      const gap = (p: number[]) => Math.hypot(p[0] - other[0], p[1] - other[1]);
      dragged.current = true;
      zoom(
        gap(to) / Math.max(1, gap(last)),
        point((to[0] + other[0]) / 2, (to[1] + other[1]) / 2),
      );
    } else if (shown.k > 1) {
      const dx = to[0] - last[0],
        dy = to[1] - last[1];
      if (!dragged.current && Math.hypot(dx, dy) < 6) return;
      dragged.current = true;
      svg.current!.setPointerCapture(e.pointerId);
      move((old) => {
        const a = clamp(old || shown);
        return clamp({ ...a, x: a.x - dx / scale, y: a.y - dy / scale });
      });
    }
    held.set(e.pointerId, to);
  }
  const release = (e: React.PointerEvent) => fingers.current.delete(e.pointerId);

  const state = new Map(bays.map((b) => [b.id, b]));
  const open = pick
    ? scene.bays.filter((b) => state.has(b.id) && pickable(state.get(b.id)!))
    : [];
  const [focused, focus] = useState("");
  const tab = [focused, selected, open[0]?.id].find(
    (id) => id && open.some((b) => b.id === id),
  );
  const target = state.get(mine || selected || "");
  return (
    <>
      <div className="map" ref={box} style={{ height: height || undefined }}>
      {width > 0 && (
        <svg
          ref={svg}
          viewBox={`${shown.x - vw / 2} ${shown.y - vh / 2} ${vw} ${vh}`}
          width={width}
          height={height}
          role={pick ? "group" : "img"}
          aria-label={
            pick
              ? "Parking map. Use the arrow keys to move between spaces."
              : "Parking map"
          }
          className={shown.k > 1 ? "zoomed" : ""}
          onPointerDown={(e) => {
            if (quiet || e.button) return;
            if (!fingers.current.size) dragged.current = false;
            if (fingers.current.size < 2)
              fingers.current.set(e.pointerId, [e.clientX, e.clientY]);
          }}
          onPointerMove={quiet ? undefined : onMove}
          onPointerUp={release}
          onPointerCancel={release}
          onPointerLeave={release}
          onClickCapture={(e) => {
            if (dragged.current) e.stopPropagation();
          }}
          onFocus={(e) => focus((e.target as SVGElement).dataset.bay || "")}
          onKeyDown={(e) => {
            const id = (e.target as SVGElement).dataset.bay;
            if (!id || !pick) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              pick(id);
              return;
            }
            const next = neighbour(open, id, e.key);
            if (!e.key.startsWith("Arrow")) return;
            e.preventDefault();
            if (!next) return;
            const b = scene.bays.find((x) => x.id === next)!;
            if (shown.k > 1) move(clamp({ ...shown, x: b.x, y: b.y }));
            svg.current!
              .querySelector<SVGElement>(`[data-bay="${CSS.escape(next)}"]`)
              ?.focus({ preventScroll: true });
          }}
        >
          {scene.road ? (
            <Roads scene={scene} route={guide ? target : undefined} />
          ) : (
            <rect
              className="lane"
              x={scene.x - scene.w}
              y={scene.y - scene.h}
              width={scene.w * 3}
              height={scene.h * 3}
            />
          )}
          {scene.bays.map((b) => {
            const at = state.get(b.id);
            if (!at) return null;
            const can = !!pick && pickable(at);
            return (
              <Slot
                key={b.id}
                box={b}
                state={at.state}
                selected={b.id === selected}
                mine={b.id === mine}
                label={b.w * scale >= 23}
                tab={can ? (b.id === tab ? 0 : -1) : undefined}
                pick={can ? pick : undefined}
              />
            );
          })}
        </svg>
      )}
      </div>
      {!quiet && (
        <div className="map-foot">
        {children}
        <div className="map-tools">
          <button
            type="button"
            aria-label="Zoom in"
            disabled={shown.k >= 6}
            onClick={() => zoom(1.6)}
          >
            <Plus />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={shown.k <= 1}
            onClick={() => zoom(1 / 1.6)}
          >
            <Minus />
          </button>
          <button
            type="button"
            aria-label="Show the whole lot"
            disabled={shown.k <= 1}
            onClick={() => move({ ...shown, k: 1 })}
          >
            <Maximize />
          </button>
        </div>
        </div>
      )}
    </>
  );
}

function Legend({ bays, mine }: { bays: Bay[]; mine?: string }) {
  const seen = new Set(bays.map((b) => b.state));
  return (
    <ul className="legend">
      {[
        ["free", "Available"],
        ["occupied", "Occupied"],
        ["held", "Reserved"],
        ["selected", mine ? "Your space" : "Selected"],
        ...(seen.has("moving") ? [["moving", "Changing"]] : []),
        ...(seen.has("uncertain") ? [["uncertain", "Uncertain"]] : []),
        ...(seen.has("review") ? [["review", "Not set up yet"]] : []),
        ...(seen.has("blocked") ? [["blocked", "Restricted"]] : []),
        ...(seen.has("offline") ? [["offline", "No data"]] : []),
      ].map(([state, name]) => (
        <li key={state}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <g
              className={
                "slot " +
                (state === "selected" ? "chosen" : state) +
                (state === "selected" && mine ? " mine" : "")
              }
            >
              <rect className="fill" x="3" y="1" width="18" height="22" rx="4" />
              {state === "occupied" && (
                <g transform="translate(12 12)">
                  <CarTop size={0.27} turn={0} />
                </g>
              )}
            </g>
          </svg>
          {name}
        </li>
      ))}
    </ul>
  );
}

/** A drawing for looking at, without controls. */
export function MapPreview({ bays, guide }: { bays: Bay[]; guide?: string }) {
  return (
    <Canvas bays={bays} selected={guide} guide pickable={() => false} quiet />
  );
}

export default function ParkingMap({
  title,
  bays,
  selected,
  mine,
  pick,
  pickable,
  guide = true,
}: {
  title: string;
  bays: Bay[];
  selected?: string;
  mine?: string;
  pick?: (id: string) => void;
  pickable: (b: Bay) => boolean;
  guide?: boolean;
}) {
  const simulated = bays.length > 0 && bays.every((b) => b.aisle);
  // A crowded camera lot is quicker to scan as a list on a phone.
  const [list, change] = useState(
    () => !simulated && window.matchMedia("(max-width: 640px)").matches,
  );
  const [all, showAll] = useState(false);
  const free = bays.filter((b) => b.state === "free" || b.id === mine);
  const rows = all || !pick ? bays : free;
  return (
    <section className="card map-card">
      <div className="section-head">
        <h2>{title}</h2>
        <div className="seg-group" role="group" aria-label="View">
          {([
            [false, "Map", MapIcon],
            [true, "List", List],
          ] as const).map(([v, name, Icon]) => (
            <button
              key={name}
              type="button"
              className={"seg" + (list === v ? " active" : "")}
              aria-pressed={list === v}
              onClick={() => change(v)}
            >
              <Icon />
              {name}
            </button>
          ))}
        </div>
      </div>
      {!bays.length ? (
        <EmptyState icon={Camera} title="No camera connected">
          <p>
            An administrator can start a source and mark its spaces on the
            Camera page.
          </p>
        </EmptyState>
      ) : list ? (
        <>
          {!!pick && (
            <label className="check">
              <input
                type="checkbox"
                checked={all}
                onChange={(e) => showAll(e.target.checked)}
              />
              Show unavailable spaces too
            </label>
          )}
          {!rows.length && <p className="muted">No spaces are available now.</p>}
          <ul className="bay-list">
            {rows.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  className={b.id === selected || b.id === mine ? "chosen" : ""}
                  aria-pressed={b.id === selected}
                  disabled={!pick || !pickable(b)}
                  onClick={() => pick?.(b.id)}
                >
                  <span className="bayid">{b.id}</span>
                  {simulated && b.state === "free" && <small>{b.distance} m</small>}
                  <StatusBadge state={b.state} />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <Canvas
          bays={bays}
          selected={selected}
          mine={mine}
          pick={pick}
          pickable={pickable}
          guide={guide}
        >
          <Legend bays={bays} mine={mine} />
        </Canvas>
      )}
    </section>
  );
}
