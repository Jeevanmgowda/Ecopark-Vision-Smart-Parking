import { useState, useEffect, useRef, lazy, Suspense } from "react";
import {
  Camera,
  CloudOff,
  Download,
  Play,
  Film,
  Images,
  Scan,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { EmptyState, Metric, Metrics, Skeleton } from "../ui/Bits";
import { Button } from "../ui/Button";
import { toast } from "../ui/messages";
import "./library.css";
const Capture = lazy(() => import("./Capture"));
type Clip = {
  id: string;
  lot: string;
  day: string;
  weather: string;
  role: string;
  photos: number;
  spaces: number;
  step: number;
};
type Detail = Clip & {
  labels: (number | null)[][];
  predictions?: number[][];
  polys: number[][][];
  timestamps: string[];
};
type Group = {
  name: string;
  split: string;
  count: number;
  kind: string;
  columns: number;
  width: number;
  height: number;
  pages: string[];
  pageSize: number;
};
type Entry = [string | number, number, string, number?, number?];
export type Source = {
  id: string;
  title: string;
  playing?: boolean;
  frame?: number;
};
const label: Record<string, string> = {
  demo: "Demo",
  train: "Training",
  validation: "Validation",
  test: "Test",
  excluded: "Excluded",
  archive: "PKLot archive",
  synthetic: "Simulation",
  recording: "Recording",
};
function useFile<T>(name: string) {
  const [state, set] = useState<{ path: string; data?: T; error?: boolean }>();
  useEffect(() => {
    if (!name) return;
    const controller = new AbortController();
    fetch("/replays/" + name + ".json", { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => set({ path: name, data }))
      .catch(() => {
        if (!controller.signal.aborted) set({ path: name, error: true });
      });
    return () => controller.abort();
  }, [name]);
  return state?.path === name ? state : undefined;
}
export async function publish(data: object) {
  const r = await fetch("/local/source", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Eco": "1" },
    body: JSON.stringify(data),
  });
  if (!r.ok)
    throw Error(
      (await r.json()).detail || "Could not change the shared source.",
    );
}
function Loading({ error }: { error?: boolean }) {
  return error ? (
    <EmptyState icon={CloudOff} title="This media is not available">
      <p>Check the connection, then reload the page.</p>
    </EmptyState>
  ) : (
    <div role="status">
      <span className="sr-only">Loading…</span>
      <Skeleton height={280} />
    </div>
  );
}
function Player({ clip, share }: { clip: Clip; share?: (v: object) => void }) {
  const info = useFile<Detail>(clip.id),
    d = info?.data;
  const ref = useRef<HTMLVideoElement>(null);
  const [i, frame] = useState(0),
    [mode, set] = useState("AI"),
    [failed, fail] = useState(false);
  const src = "/replays/" + clip.id;
  const jump = (n: number) => {
    const v = ref.current;
    if (!v) return;
    v.pause();
    v.currentTime = n * clip.step;
    frame(n);
  };
  const truth = d?.labels[i] ?? [],
    pred = d?.predictions?.[i],
    row = mode === "AI" && pred ? pred : truth;
  const known = truth.filter((v) => v != null).length;
  const correct = pred?.filter((v, j) => v === truth[j]).length ?? 0;
  return (
    <div className="stack">
      <div className="section-head">
        <h2>
          {clip.lot} {clip.weather} {clip.day}
        </h2>
        <span className="badge">
          {label[clip.role]}, {(clip.step * clip.photos).toFixed(1)} s
        </span>
      </div>
      <div className="movie">
        <video
          ref={ref}
          controls
          playsInline
          preload="metadata"
          src={src + ".mp4"}
          onError={() => fail(true)}
          onTimeUpdate={(e) =>
            frame(
              Math.min(
                clip.photos - 1,
                Math.floor(e.currentTarget.currentTime / clip.step + 0.00001),
              ),
            )
          }
        />
        {d && mode !== "Off" && row.length > 0 && (
          <svg viewBox="0 0 1280 720" aria-hidden="true">
            {d.polys.map((poly, n) => {
              const color =
                row[n] == null ? "#d1d5db" : row[n] ? "#ff5a4f" : "#2dff9a";
              return (
                <polygon
                  key={n}
                  points={poly.map((pt) => pt.join(",")).join(" ")}
                  fill={color}
                  fillOpacity=".16"
                  stroke={color}
                  strokeWidth="3"
                />
              );
            })}
          </svg>
        )}
      </div>
      {failed && (
        <p className="notice bad" role="alert">
          This browser could not play the video. Download the MP4 below.
        </p>
      )}
      {!d ? (
        <Loading error={info?.error} />
      ) : (
        <>
          <div className="between wrap">
            <div className="row">
              <Button
                variant="ghost"
                className="btn-icon"
                aria-label="Previous frame"
                disabled={!i}
                onClick={() => jump(i - 1)}
              >
                <ChevronLeft />
              </Button>
              <span className="count">
                Frame {i + 1} of {clip.photos}
              </span>
              <Button
                variant="ghost"
                className="btn-icon"
                aria-label="Next frame"
                disabled={i === clip.photos - 1}
                onClick={() => jump(i + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
            {d.timestamps[i] && (
              <strong>{d.timestamps[i].slice(11).replaceAll("_", ":")}</strong>
            )}
            {!!row.length && (
              <select
                className="select"
                aria-label="Overlay"
                value={pred ? mode : mode === "Off" ? "Off" : "Labels"}
                onChange={(e) => set(e.target.value)}
              >
                {pred && <option value="AI">Model predictions</option>}
                <option value="Labels">Dataset labels</option>
                <option value="Off">Hide overlay</option>
              </select>
            )}
          </div>
          {row.length > 0 && (
            <Metrics>
              <Metric label="Available" tone="free" value={row.filter((x) => x === 0).length} />
              <Metric label="Occupied" tone="occupied" value={row.filter((x) => x === 1).length} />
              <Metric label="Total" value={row.length} />
              {pred && known > 0 && (
                <Metric label="Correct in this frame" value={Math.round((100 * correct) / known) + "%"} />
              )}
            </Metrics>
          )}
          <small>
            {pred
              ? "Predictions were computed on the original clip with the model the app uses for this camera. Accuracy compares this frame with known labels. "
              : row.length
                ? "Recorded occupancy labels. "
                : "Video only. "}
            {!!row.length &&
              "Green is available, red is occupied and grey is unknown."}
          </small>
          {share && !!row.length && (
            <div className="row wrap">
              <Button
                onClick={() => share({ id: clip.id, frame: i, playing: true })}
              >
                <Play /> Play on all dashboards
              </Button>
              <Button
                variant="ghost"
                onClick={() => share({ id: clip.id, frame: i, playing: false })}
              >
                Share this frame
              </Button>
            </div>
          )}
          <div className="row wrap">
            <a className="btn btn-ghost" download href={src + ".mp4"}>
              <Download size={16} /> MP4
            </a>
            <a className="btn btn-ghost" download href={src + ".json"}>
              Annotations JSON
            </a>
          </div>
        </>
      )}
    </div>
  );
}
function Recordings({ share }: { share?: (v: object) => void }) {
  const info = useFile<Clip[]>("index"),
    [n, select] = useState(0),
    clips = info?.data;
  if (!clips) return <Loading error={info?.error} />;
  const clip = clips[n];
  return (
    <div className="stack">
      <label className="field">
        Recording ({clips.length} clips)
        <select className="select" value={n} onChange={(e) => select(+e.target.value)}>
          {clips.map((c, i) => (
            <option key={c.id} value={i}>
              {c.lot} {c.weather} {c.day} ({label[c.role]})
            </option>
          ))}
        </select>
      </label>
      <Player key={clip.id} clip={clip} share={share} />
    </div>
  );
}
function Gallery({ kind }: { kind: string }) {
  const info = useFile<Group[]>("gallery");
  const groups = info?.data?.filter((x) => x.kind === kind) ?? [];
  const [index, choose] = useState(0),
    [page, go] = useState(0),
    [pos, select] = useState(0);
  const group = groups[index],
    name = group?.pages[page] || "";
  const meta = useFile<Entry[]>(name),
    rows = meta?.data;
  if (!group) return <Loading error={info?.error} />;
  const photo = kind === "photo",
    src = "/replays/" + name + ".webp";
  const tile = (i: number) => ({
    backgroundImage: "url(" + src + ")",
    backgroundSize:
      group.columns * 100 +
      "% " +
      Math.ceil((rows?.length || 1) / group.columns) * 100 +
      "%",
    backgroundPosition:
      ((i % group.columns) / (group.columns - 1)) * 100 +
      "% " +
      (Math.floor(i / group.columns) * 100) /
        Math.max(1, Math.ceil((rows?.length || 1) / group.columns) - 1) +
      "%",
    aspectRatio: group.width + "/" + group.height,
  });
  const item = rows?.[pos];
  function move(p: number) {
    go(p);
    select(0);
  }
  return (
    <div className="stack">
      <label className="field">
        {groups.reduce((n, g) => n + g.count, 0).toLocaleString("en-US")}{" "}
        {photo ? "PKLot photographs" : "parking-space crops"}
        <select
                className="select"
          value={index}
          onChange={(e) => {
            choose(+e.target.value);
            move(0);
          }}
        >
          {groups.map((g, i) => (
            <option key={i} value={i}>
              {g.name}, {(label[g.split] || g.split).toLowerCase()} ({g.count})
            </option>
          ))}
        </select>
      </label>
      <div className="pager">
        <Button
          variant="ghost"
          disabled={!page}
          onClick={() => move(page - 1)}
        >
          <ChevronLeft /> Previous
        </Button>
        <select
                className="select"
          aria-label="Page"
          value={page}
          onChange={(e) => move(+e.target.value)}
        >
          {group.pages.map((_, i) => (
            <option key={i} value={i}>
              Page {i + 1} of {group.pages.length}
            </option>
          ))}
        </select>
        <Button
          variant="ghost"
          disabled={page === group.pages.length - 1}
          onClick={() => move(page + 1)}
        >
          Next <ChevronRight />
        </Button>
      </div>
      {rows && item ? (
        <>
          <div className={"inspect " + kind}>
            <div
              className="focusPhoto"
              role="img"
              aria-label="Selected sample"
              style={tile(pos)}
            />
            <div className="stack">
              <small>
                {group.name}, {page * group.pageSize + pos + 1} of {group.count}
              </small>
              <strong>
                {photo
                  ? String(item[0]).replace("_", " ").replaceAll("_", ":")
                  : "Sample #" + item[0]}
              </strong>
              <p>
                {item[2]}.{" "}
                {photo
                  ? item[3]
                    ? item[4] + " free, " + item[1] + " occupied of " + item[3]
                    : "The dataset has no labels for this photo"
                  : item[1]
                    ? "Occupied"
                    : "Free"}
              </p>
              <small>
                {photo
                  ? "PKLot camera view, 448 × 252"
                  : group.split === "excluded"
                    ? "Excluded from the final camera model."
                    : label[group.split] + " set, 64 × 64"}
              </small>
              <a className="link" href={src} download>
                Download image sheet
              </a>
              <a className="link" href={"/replays/" + name + ".json"} download>
                Download labels
              </a>
            </div>
          </div>
          <div className={"galleryGrid " + kind}>
            {rows.map((r, i) => (
              <button
                type="button"
                key={i}
                aria-label={"Sample " + r[0]}
                aria-pressed={i === pos}
                style={tile(i)}
                onClick={() => select(i)}
              />
            ))}
          </div>
        </>
      ) : (
        <Loading error={meta?.error} />
      )}
    </div>
  );
}
export default function Library({
  manage = false,
  source,
}: {
  manage?: boolean;
  source?: Source;
}) {
  const [tab, choose] = useState("Recordings");
  const share = async (data: object) => {
    try {
      await publish(data);
      toast("Source updated. Every dashboard follows it now.");
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const tabs = [
    ["Recordings", Film],
    ["Photos", Images],
    ["Training data", Scan],
    ...(manage ? [["My camera", Camera] as const] : []),
  ] as const;
  return (
    <div className="stack library">
      {!manage && (
        <div>
          <h1>Recordings and datasets</h1>
          <p className="lede">
            The footage and photos used to build and test the detector.
          </p>
        </div>
      )}
      {manage && (
        <div className="notice info">
          <span className="grow">
            Every dashboard follows: <b>{source?.title || "Traffic simulator"}</b>
          </span>
          {source && (
            <Button
              variant="ghost"
              onClick={() => {
                choose("Recordings");
                return share({ id: "demo" });
              }}
            >
              Restore the simulator
            </Button>
          )}
        </div>
      )}
      <div className="scroll-x">
        <div className="seg-group" role="group" aria-label="Collection">
          {tabs.map(([name, Icon]) => (
            <button
              key={name}
              type="button"
              className={"seg" + (tab === name ? " active" : "")}
              aria-pressed={tab === name}
              onClick={() => choose(name)}
            >
              <Icon aria-hidden="true" />
              {name}
            </button>
          ))}
        </div>
      </div>
      <section className="card">
        {tab === "Recordings" ? (
          <Recordings share={manage ? share : undefined} />
        ) : tab === "My camera" ? (
          <Suspense fallback={<Loading />}>
            <Capture />
          </Suspense>
        ) : (
          <Gallery key={tab} kind={tab === "Photos" ? "photo" : "crop"} />
        )}
      </section>
    </div>
  );
}
