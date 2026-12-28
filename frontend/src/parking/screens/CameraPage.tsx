import { useEffect, useRef, useState } from "react";
import {
  Cctv,
  Maximize,
  PenLine,
  Plug,
  ScanSearch,
  Unplug,
  Upload,
} from "lucide-react";
import { EmptyState } from "../../ui/Bits";
import { Button } from "../../ui/Button";
import { ask, toast } from "../../ui/messages";
import { api, percent, recording } from "../api";
import BayStudio, { type BayClient } from "../BayStudio";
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

function LayoutEditor({
  first,
  size,
  detect,
  close,
}: {
  first: Shape[];
  size: number[];
  detect: boolean;
  close: () => void;
}) {
  // The studio compares against the layout it was opened with; every poll brings a new array.
  const [saved] = useState(first);
  const [turn, next] = useState(0);
  // It shows live statuses, so its picture must not stay on an old frame.
  useEffect(() => {
    const often = setInterval(() => !document.hidden && next((n) => n + 1), 3000);
    return () => clearInterval(often);
  }, []);
  return (
    <BayStudio
      client={bayClient}
      image={"/local/frame?raw=true&t=" + turn}
      size={size}
      saved={saved}
      autoDetect={detect}
      onSaved={() => {
        const failed = (e: unknown) => toast((e as Error).message, true);
        toast(
          "Saved the layout.",
          false,
          saved.length
            ? () => bayClient.save(saved).then(() => toast("Back to the previous layout."), failed)
            : undefined,
        );
        close();
      }}
      onClose={close}
    />
  );
}

export default function CameraPage({ s, act }: { s: Snapshot; act: Action }) {
  const [kind, set] = useState("video");
  // Nothing picked yet: the menu shows the recording that is playing.
  const [picked, value] = useState<string>();
  const [err, msg] = useState("");
  const [busy, wait] = useState("");
  const [editing, edit] = useState<"" | "edit" | "detect">("");
  const feed = s.feed;
  const playing =
    s.videos.find((x) => x === feed?.source?.name) /* null until the first frame */ ||
    s.videos.find((x) => x.startsWith("camera_demo")) ||
    s.videos[0];
  const v =
    picked ??
    ({ video: playing, webcam: "0", dataset: "UFPR04" } as Record<string, string>)[kind] ??
    "";
  const ready = feed?.frame_size;
  // Spaces the app found by itself wait here until someone approves them.
  const waiting = !!ready && (!s.layout.length || !!feed.needs_review);
  useEffect(() => {
    if (!ready || !sessionStorage.getItem("calibrate")) return;
    sessionStorage.removeItem("calibrate");
    if (waiting) edit("detect");
  }, [ready, waiting]);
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
      sessionStorage.setItem("calibrate", "1"); // a new recording goes straight to calibration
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
                <div className="row wrap">
                  <Button variant="ghost" onClick={() => edit("edit")}>
                    <PenLine /> {waiting ? "Review spaces" : "Edit spaces"}
                  </Button>
                  <Button variant="ghost" onClick={() => edit("detect")}>
                    <ScanSearch /> Recalibrate
                  </Button>
                </div>
              )}
            </div>
            {feed.view === "changed" && (
              <p className="notice bad" role="alert">
                The camera view has changed, so occupancy is paused. Recalibrate
                the spaces, or point the camera back.
              </p>
            )}
            {!editing && !!feed.needs_review && (
              <p className="notice info" role="status">
                {feed.needs_review} automatically found spaces need review.
                Drivers are not sent to them until you save the layout.
              </p>
            )}
            {editing ? (
              <LayoutEditor
                first={s.layout}
                size={feed.frame_size}
                detect={editing === "detect"}
                close={() => edit("")}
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
                  <span>
                    <i className="key uncertain" /> Uncertain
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
