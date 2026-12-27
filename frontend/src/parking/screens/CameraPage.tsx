import { useEffect, useRef, useState } from "react";
import {
  Cctv,
  Eraser,
  Maximize,
  PenLine,
  Plug,
  ScanSearch,
  Undo2,
  Unplug,
  Upload,
} from "lucide-react";
import { EmptyState } from "../../ui/Bits";
import { Button } from "../../ui/Button";
import { ask, toast } from "../../ui/messages";
import { api, percent, recording } from "../api";
import Train from "../Train";
import type { Action, Shape, Snapshot } from "../types";
import { resumeWebcam, startWebcam, stopWebcam, useWebcam } from "../webcam";

const kinds: Record<string, string> = {
  video: "Recording",
  browser: "Webcam (this device)",
  url: "CCTV stream",
  dataset: "PKLot photos",
  webcam: "Camera attached to the server",
  picamera: "Pi Camera on the server",
};
const methods: Record<string, string> = {
  ensemble: "Ensemble",
  cnn: "CNN",
  hog_svm: "HOG-SVM",
  threshold: "Threshold",
};

/** The picture with its predictions drawn in by the server. */
function Feed({ name }: { name: string }) {
  const [state, tell] = useState<"wait" | "ok" | "lost">("wait");
  const box = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  // Ask for frames at the camera's pace without waiting for the last one, so the
  // distance to the server delays the picture but does not slow it down.
  useEffect(() => {
    let sent = 0, shown = 0, waiting = 0, resume = 0, stamp = "", url = "", gone = false;
    async function ask() {
      const turn = ++sent;
      waiting++;
      try {
        const r = await fetch("/local/frame" + (stamp && "?after=" + stamp), {
          signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) throw Error();
        const next = r.headers.get("X-Frame") ?? "";
        const image = r.status === 200 ? await r.blob() : null;
        // Replies can overtake each other: never go back to an older frame.
        if (gone || turn < shown) return;
        shown = turn;
        if (image && next !== stamp && picture.current) {
          const old = url;
          stamp = next;
          url = picture.current.src = URL.createObjectURL(image);
          if (old) URL.revokeObjectURL(old);
        }
        tell("ok");
      } catch {
        if (gone || turn < shown) return;
        resume = performance.now() + 1500;
        tell("lost");
      } finally {
        waiting--;
      }
    }
    const timer = window.setInterval(() => {
      if (!document.hidden && waiting < (stamp ? 4 : 1) && performance.now() >= resume) void ask();
    }, 125);
    void ask();
    return () => {
      clearInterval(timer);
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  return (
    <div className="feed" ref={box}>
      <img
        ref={picture}
        alt={name + " with occupancy predictions"}
        className={state === "ok" ? "" : "dim"}
      />
      {state !== "ok" && (
        <p role="status">
          {state === "wait" ? "Loading the picture…" : "No picture. Trying again…"}
        </p>
      )}
      {document.fullscreenEnabled && (
        <button
          type="button"
          aria-label="Full screen"
          title="Full screen"
          onClick={() =>
            void (document.fullscreenElement
              ? document.exitFullscreen()
              : box.current!.requestFullscreen()
            ).catch(() => undefined)
          }
        >
          <Maximize />
        </button>
      )}
    </div>
  );
}

function LayoutEditor({
  first,
  size: [w, h],
  close,
}: {
  first: Shape[];
  size: number[];
  close: () => void;
}) {
  const [shapes, edit] = useState(first);
  const [points, mark] = useState<number[][]>([]);
  const failed = (e: unknown) => toast((e as Error).message, true);
  return (
    <div className="stack">
      <p>
        Select the four corners of a space, in order around it. Undo removes the
        last corner or space.
      </p>
      <svg
        className="editor"
        viewBox={"0 0 " + w + " " + h}
        role="img"
        aria-label={`Camera picture with ${shapes.length} marked spaces`}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const pts = [
            ...points,
            [
              ((e.clientX - rect.left) * w) / rect.width,
              ((e.clientY - rect.top) * h) / rect.height,
            ],
          ];
          if (pts.length < 4) return mark(pts);
          let n = shapes.length + 1;
          while (shapes.some((b) => b.id === "S" + n)) n++;
          edit([...shapes, { id: "S" + n, type: "standard", poly: pts }]);
          mark([]);
        }}
      >
        <image href="/local/frame?raw=true" width={w} height={h} />
        {shapes.map((b) => (
          <polygon key={b.id} points={b.poly.join(" ")}>
            <title>{b.id}</title>
          </polygon>
        ))}
        {points.length > 1 && <polyline points={points.join(" ")} />}
        {points.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={w / 160} />
        ))}
      </svg>
      <div className="row wrap">
        <Button
          onClick={async () => {
            try {
              await api("layout", shapes);
              toast(
                `Saved ${shapes.length} spaces.`,
                false,
                first.length
                  ? () =>
                      api("layout", first).then(
                        () => toast(`Back to the previous ${first.length} spaces.`),
                        failed,
                      )
                  : undefined,
              );
              close();
            } catch (e) {
              failed(e);
            }
          }}
        >
          Save {shapes.length} spaces
        </Button>
        <Button
          variant="ghost"
          disabled={!points.length && !shapes.length}
          onClick={() =>
            points.length
              ? mark(points.slice(0, -1))
              : edit(shapes.slice(0, -1))
          }
        >
          <Undo2 /> Undo
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            try {
              edit(await api("detect"));
              mark([]);
            } catch (e) {
              failed(e);
            }
          }}
        >
          <ScanSearch /> Find spaces automatically
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            edit([]);
            mark([]);
          }}
        >
          <Eraser /> Clear
        </Button>
        <Button variant="plain" onClick={close}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export default function CameraPage({ s, act }: { s: Snapshot; act: Action }) {
  const [kind, set] = useState("video");
  // Nothing picked yet: the menu shows the recording that is playing.
  const [picked, value] = useState<string>();
  const [err, msg] = useState("");
  const [busy, wait] = useState("");
  const [editing, edit] = useState(false);
  const feed = s.feed;
  const playing =
    s.videos.find((x) => x === feed?.source.name) ||
    s.videos.find((x) => x.startsWith("camera_demo")) ||
    s.videos[0];
  const v =
    picked ??
    ({ video: playing, webcam: "0", dataset: "UFPR04" } as Record<string, string>)[kind] ??
    "";
  const ready = feed?.frame_size;
  const webcam = useWebcam();
  useEffect(resumeWebcam, []);
  async function start(source: string, input: string) {
    wait(source);
    msg("");
    try {
      if (source === "browser") await startWebcam();
      const r = await api(
        "source",
        { action: source, value: input },
        AbortSignal.timeout(90000),
      );
      if (source !== "browser") stopWebcam();
      const to = "/admin?lot=" + r.lot + "#Camera";
      if (location.pathname + location.search + location.hash === to) location.reload();
      else location.assign(to);
    } catch (e) {
      if (source === "browser") stopWebcam();
      msg((e as Error).message);
    } finally {
      wait("");
    }
  }
  async function upload(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target,
      file = input.files?.[0];
    if (!file) return;
    if (file.size > s.uploadLimit) {
      msg(
        `Videos up to ${Math.floor(s.uploadLimit / 1e6)} MB can be uploaded here. Use the desktop app for longer recordings.`,
      );
      input.value = "";
      return;
    }
    const fd = new FormData();
    fd.set("video", file);
    wait("upload");
    msg("");
    try {
      const r = await api("upload", fd, AbortSignal.timeout(120000));
      await start("video", r.name);
    } catch (e) {
      msg((e as Error).message);
      wait("");
    }
  }
  const score = feed && feed.accuracy?.[feed.method];
  return (
    <div className="split camera">
      <section className="card stack">
        {feed && ready ? (
          <>
            <div className="section-head">
              <div>
                <h2 className="wrap-any" title={feed.source.name}>
                  {recording(feed.source.name)}
                </h2>
                <p>
                  {Number(feed.fps).toFixed(1)} frames per second,{" "}
                  {s.layout.length} spaces marked
                </p>
              </div>
              {!editing && (
                <Button variant="ghost" onClick={() => edit(true)}>
                  <PenLine /> Edit spaces
                </Button>
              )}
            </div>
            {editing ? (
              <LayoutEditor
                first={s.layout}
                size={feed.frame_size}
                close={() => edit(false)}
              />
            ) : (
              <>
                <Feed name={feed.source.name} />
                {feed.source.kind === "browser" &&
                  (webcam.on ? (
                    !s.layout.length && (
                      <p className="notice info">
                        The camera is on. Choose Edit spaces to mark the parking
                        spaces in the picture.
                      </p>
                    )
                  ) : (
                    <div className="notice info" role="status">
                      <p>
                        {webcam.error ||
                          "This tab is not sending a picture. The camera may be running on another device."}
                      </p>
                      <Button
                        variant="ghost"
                        busy={busy === "browser"}
                        disabled={!!busy}
                        onClick={() => start("browser", "")}
                      >
                        Use this device’s camera
                      </Button>
                    </div>
                  ))}
                <div className="legend">
                  <span>
                    <i className="key free" /> Available
                  </span>
                  <span>
                    <i className="key occupied" /> Occupied
                  </span>
                </div>
              </>
            )}
          </>
        ) : (
          <EmptyState icon={Cctv} title="No camera in this lot">
            <p>
              Choose a source to start. The picture, the detected spaces and the
              driver map all follow it.
            </p>
          </EmptyState>
        )}
      </section>
      <div className="stack">
        {feed && ready && (
          <section className="card stack">
            <h2>Detection</h2>
            <label className="field">
              Method
              <select
                className="select"
                value={feed.method}
                onChange={(e) => act("method", e.target.value)}
              >
                {Object.entries(methods).map(([k, name]) => (
                  <option key={k} value={k}>
                    {name}
                  </option>
                ))}
              </select>
              <small>
                {score
                  ? `${percent(score.accuracy)} correct so far on this labelled recording.`
                  : "This source has no reference labels, so its accuracy is not measured."}
              </small>
            </label>
          </section>
        )}
        <section className="card stack">
          <h2>{feed ? "Change source" : "Connect a source"}</h2>
          <label className="field">
            Source type
            <select
              className="select"
              value={kind}
              onChange={(e) => {
                set(e.target.value);
                value(undefined);
              }}
            >
              {Object.entries(kinds).map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {kind === "video" || kind === "dataset" ? (
            <label className="field">
              {kind === "video" ? "Recording" : "Camera view"}
              <select
                className="select"
                value={v}
                onChange={(e) => value(e.target.value)}
              >
                {(kind === "video" ? s.videos : ["UFPR04", "UFPR05", "PUCPR"]).map(
                  (x) => (
                    <option key={x} value={x}>
                      {recording(x)}
                    </option>
                  ),
                )}
              </select>
            </label>
          ) : (
            kind !== "picamera" &&
            kind !== "browser" && (
              <label className="field">
                {kind === "webcam" ? "Device number" : "Stream address"}
                <input
                  className="input"
                  value={v}
                  inputMode={kind === "webcam" ? "numeric" : "url"}
                  placeholder={kind === "webcam" ? "0" : "rtsp://…"}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => value(e.target.value)}
                />
              </label>
            )
          )}
          {kind === "browser" && (
            <small>
              Your browser asks for permission first. Keep this tab open: the
              picture stops when you close it.
            </small>
          )}
          <Button
            busy={busy === kind}
            disabled={!!busy || (kind !== "picamera" && kind !== "browser" && !v)}
            onClick={() => start(kind, v)}
          >
            <Plug /> {busy === kind ? "Connecting…" : "Connect"}
          </Button>
          {feed && (
            <Button
              variant="danger"
              busy={busy === "disconnect"}
              disabled={!!busy}
              onClick={async () => {
                if (
                  await ask({
                    title: "Disconnect this camera?",
                    body: "Drivers stop seeing its spaces until a source is connected again.",
                    action: "Disconnect",
                    danger: true,
                  })
                )
                  await start("disconnect", "");
              }}
            >
              <Unplug /> Disconnect
            </Button>
          )}
          <label className="field">
            <span className="row">
              <Upload size={16} aria-hidden="true" /> Upload a video and play it
            </span>
            <input
              className="input"
              type="file"
              accept="video/*"
              disabled={!!busy}
              onChange={upload}
            />
            <small role="status">
              {busy === "upload"
                ? "Uploading…"
                : `Up to ${Math.floor(s.uploadLimit / 1e6)} MB.`}
            </small>
          </label>
          {(err || (!feed && webcam.error)) && (
            <p className="notice bad" role="alert">
              {err || webcam.error}
            </p>
          )}
        </section>
        <Train />
      </div>
    </div>
  );
}
