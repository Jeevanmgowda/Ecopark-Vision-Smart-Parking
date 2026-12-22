import { useState, useEffect, useRef, lazy, Suspense } from "react";
import {
  Camera,
  Download,
  Film,
  Images,
  Scan,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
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
  return (
    <p role="status">
      {error ? "Media unavailable. Reload to try again." : "Loading dataset…"}
    </p>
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
      <div className="between wrap">
        <h2>
          {clip.lot} {clip.weather} {clip.day}
        </h2>
        <small>
          {label[clip.role]} · {(clip.step * clip.photos).toFixed(1)} s
        </small>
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
                row[n] == null ? "#d1d5db" : row[n] ? "#ff7867" : "#35ffc1";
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
        <p role="alert">
          This browser could not play the video. Download the MP4 below.
        </p>
      )}
      {!d ? (
        <Loading error={info?.error} />
      ) : (
        <>
          <div className="between wrap">
            <div className="row">
              <button
                className="soft"
                aria-label="Previous frame"
                disabled={!i}
                onClick={() => jump(i - 1)}
              >
                <ChevronLeft />
              </button>
              <span>
                {i + 1} / {clip.photos}
              </span>
              <button
                className="soft"
                aria-label="Next frame"
                disabled={i === clip.photos - 1}
                onClick={() => jump(i + 1)}
              >
                <ChevronRight />
              </button>
            </div>
            {d.timestamps[i] && (
              <strong>{d.timestamps[i].slice(11).replaceAll("_", ":")}</strong>
            )}
            {!!row.length && (
              <select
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
            <div className="tiles">
              {[
                ["Free", row.filter((x) => x === 0).length],
                ["Occupied", row.filter((x) => x === 1).length],
                ["Total bays", row.length],
                ...(pred && known
                  ? [
                      [
                        "Frame accuracy",
                        Math.round((100 * correct) / known) + "%",
                      ],
                    ]
                  : []),
              ].map(([k, n]) => (
                <div className="panel" key={k}>
                  <small>{k}</small>
                  <h2>{n}</h2>
                </div>
              ))}
            </div>
          )}
          <small>
            {pred
              ? "Predictions were computed on the original clip with the model the app uses for this camera. Accuracy compares this frame with known labels. "
              : row.length
                ? "Recorded occupancy labels. "
                : "Video only. "}
            {!!row.length &&
              "Green indicates free, coral indicates occupied and gray indicates unknown."}
          </small>
          {share && !!row.length && (
            <div className="row wrap">
              <button
                onClick={() => share({ id: clip.id, frame: i, playing: true })}
              >
                Play on all dashboards
              </button>
              <button
                className="soft"
                onClick={() => share({ id: clip.id, frame: i, playing: false })}
              >
                Share this frame
              </button>
            </div>
          )}
          <div className="row wrap">
            <a className="button soft" download href={src + ".mp4"}>
              <Download size={16} /> MP4
            </a>
            <a className="button soft" download href={src + ".json"}>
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
      <label>
        Recording · {clips.length} clips
        <select value={n} onChange={(e) => select(+e.target.value)}>
          {clips.map((c, i) => (
            <option key={c.id} value={i}>
              {label[c.role]} · {c.lot} {c.weather} {c.day}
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
      <label>
        {groups.reduce((n, g) => n + g.count, 0).toLocaleString("en-US")}{" "}
        {photo ? "PKLot photographs" : "parking-space crops"}
        <select
          value={index}
          onChange={(e) => {
            choose(+e.target.value);
            move(0);
          }}
        >
          {groups.map((g, i) => (
            <option key={i} value={i}>
              {g.name} · {label[g.split] || g.split} · {g.count}
            </option>
          ))}
        </select>
      </label>
      <div className="between wrap">
        <button
          className="soft"
          disabled={!page}
          onClick={() => move(page - 1)}
        >
          Previous
        </button>
        <select
          aria-label="Page"
          value={page}
          onChange={(e) => move(+e.target.value)}
        >
          {group.pages.map((_, i) => (
            <option key={i} value={i}>
              Page {i + 1} / {group.pages.length}
            </option>
          ))}
        </select>
        <button
          className="soft"
          disabled={page === group.pages.length - 1}
          onClick={() => move(page + 1)}
        >
          Next
        </button>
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
                {group.name} · {page * group.pageSize + pos + 1} / {group.count}
              </small>
              <strong>
                {photo
                  ? String(item[0]).replace("_", " ").replaceAll("_", ":")
                  : "Sample #" + item[0]}
              </strong>
              <p>
                {item[2]} ·{" "}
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
                  ? "PKLot camera view · 448 × 252"
                  : group.split === "excluded"
                    ? "Excluded from the final camera model."
                    : label[group.split] + " split · 64 × 64"}
              </small>
              <a href={src} download>
                Download image sheet
              </a>
              <a href={"/replays/" + name + ".json"} download>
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
  const [tab, choose] = useState("Recordings"),
    [msg, set] = useState("");
  const share = async (data: object) => {
    try {
      await publish(data);
      set("Source updated. All dashboards will refresh automatically.");
    } catch (e) {
      set((e as Error).message);
    }
  };
  return (
    <section className="panel stack library">
      <div className="between wrap">
        <h2>
          <Film />
          Camera library
        </h2>
        {!manage && <a href="/">All dashboards</a>}
      </div>
      {manage && (
        <div className="between wrap notice">
          <span>Shared source · {source?.title || "Traffic simulator"}</span>
          {source && (
            <button
              className="soft"
              onClick={() => {
                choose("Recordings");
                void share({ id: "demo" });
              }}
            >
              Restore simulator
            </button>
          )}
        </div>
      )}
      <div className="row wrap">
        {(
          [
            ["Recordings", Film],
            ["Photos", Images],
            ["Training data", Scan],
            ...(manage ? [["My camera", Camera] as const] : []),
          ] as const
        ).map(([name, Icon]) => (
          <button
            key={String(name)}
            className={tab === name ? "" : "soft"}
            onClick={() => {
              choose(String(name));
              set("");
            }}
          >
            <Icon size={17} />
            {String(name)}
          </button>
        ))}
      </div>
      {msg && <p role="status">{msg}</p>}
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
  );
}
