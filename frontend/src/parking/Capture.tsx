import { useEffect, useRef, useState } from "react";
import * as ort from "onnxruntime-web/wasm";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { Button } from "../ui/Button";
import { publish } from "./Library";
type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };
let model: Promise<ort.InferenceSession> | undefined;
async function predict(
  media: HTMLVideoElement | HTMLImageElement,
  boxes: Box[],
) {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = { wasm: new URL(wasm, location.href).href };
  model ??= ort.InferenceSession.create("/replays/cnn.onnx", {
    executionProviders: ["wasm"],
  }).catch((e) => {
    model = undefined;
    throw e;
  });
  const session = await model;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const c = canvas.getContext("2d", { willReadFrequently: true })!;
  const w =
      media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth,
    h =
      media instanceof HTMLVideoElement
        ? media.videoHeight
        : media.naturalHeight;
  if (!w || !h) throw Error("Wait for the image to load.");
  const result = [];
  for (const box of boxes) {
    c.save();
    if (box.w * w > box.h * h) {
      c.translate(0, 64);
      c.rotate(-Math.PI / 2);
    }
    c.drawImage(
      media,
      (box.x - box.w * 0.44) * w,
      (box.y - box.h * 0.44) * h,
      box.w * 0.88 * w,
      box.h * 0.88 * h,
      0,
      0,
      64,
      64,
    );
    c.restore();
    const pixels = c.getImageData(0, 0, 64, 64).data;
    const blob = new Float32Array(3 * 4096);
    for (let i = 0; i < 4096; i++)
      for (let j = 0; j < 3; j++)
        blob[j * 4096 + i] = pixels[4 * i + 2 - j] / 255;
    const out = await session.run({
      input: new ort.Tensor("float32", blob, [1, 3, 64, 64]),
    });
    const logits = out.logits.data as Float32Array;
    result.push({ x: box.x, y: box.y, occupied: logits[1] > logits[0] });
  }
  return result;
}
export default function Capture() {
  const vid = useRef<HTMLVideoElement>(null),
    pic = useRef<HTMLImageElement>(null),
    stream = useRef<MediaStream | null>(null);
  const [file, show] = useState(""),
    [photo, image] = useState(false),
    [boxes, draw] = useState<Box[]>([]),
    [first, point] = useState<Point>(),
    [labels, mark] = useState<boolean[]>([]);
  const [msg, set] = useState(""),
    [sharing, share] = useState(false),
    [busy, lock] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  useEffect(
    () => () => {
      if (file.startsWith("blob:")) URL.revokeObjectURL(file);
    },
    [file],
  );
  function stop() {
    share(false);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (vid.current) vid.current.srcObject = null;
    show("");
    image(false);
    mark([]);
    draw([]);
    point(undefined);
    set("");
  }
  async function webcam() {
    stop();
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      if (!alive.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      show("camera");
    } catch {
      set("Allow camera permission or choose a local file.");
    }
  }
  useEffect(() => {
    if (file === "camera" && vid.current)
      vid.current.srcObject = stream.current;
  }, [file]);
  useEffect(() => {
    if (!sharing) return;
    let end = false,
      timer = 0;
    async function update() {
      try {
        const media = photo ? pic.current : vid.current;
        if (!media) throw Error("Load a source first.");
        if (
          media instanceof HTMLVideoElement &&
          file === "camera" &&
          stream.current?.getVideoTracks()[0]?.readyState !== "live"
        )
          throw Error("Camera disconnected.");
        const bays = await predict(media, boxes);
        if (end) return;
        await publish({ id: "live", bays });
        if (!end) {
          mark(bays.map((b) => b.occupied));
          set(
            "Sharing " +
              bays.filter((b) => !b.occupied).length +
              " free of " +
              bays.length +
              " bays.",
          );
          timer = window.setTimeout(update, 1900);
        }
      } catch (e) {
        if (!end) {
          set((e as Error).message);
          share(false);
        }
      }
    }
    update();
    return () => {
      end = true;
      clearTimeout(timer);
    };
  }, [sharing, file, boxes, photo]);
  const canEdit = !sharing && !busy;
  return (
    <div className="stack">
      <p>
        Choose a still photo, MP4 or webcam. Mark each bay by tapping two
        opposite corners. The trained CNN runs on this device. Only bay
        positions and occupancy are sent to Neon when you share.
      </p>
      <div className="row wrap">
        <Button disabled={busy} onClick={webcam}>
          Open camera
        </Button>
        <input
          className="input grow"
          aria-label="Select photo or recording"
          disabled={busy}
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            stop();
            image(f.type.startsWith("image/"));
            show(URL.createObjectURL(f));
            e.target.value = "";
          }}
        />
        {file && (
          <Button variant="ghost" onClick={stop}>
            Close source
          </Button>
        )}
      </div>
      {file && (
        <>
          <div className="movie mark">
            {photo ? (
              <img ref={pic} src={file} alt="Parking lot to calibrate" />
            ) : (
              <video
                ref={vid}
                src={file === "camera" ? undefined : file}
                muted
                autoPlay
                loop
                playsInline
                onError={() => set("Unsupported video. Try an H.264 MP4.")}
              />
            )}
            <svg
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              aria-label="Mark parking spaces"
              onClick={(e) => {
                if (!canEdit || boxes.length >= 60) return;
                const r = e.currentTarget.getBoundingClientRect(),
                  x = (e.clientX - r.left) / r.width,
                  y = (e.clientY - r.top) / r.height;
                if (!first) {
                  point({ x, y });
                  return;
                }
                const w = Math.abs(first.x - x),
                  h = Math.abs(first.y - y);
                if (w > 0.012 && h > 0.012) {
                  draw([
                    ...boxes,
                    { x: (x + first.x) / 2, y: (y + first.y) / 2, w, h },
                  ]);
                  mark([]);
                }
                point(undefined);
              }}
            >
              {first && (
                <circle
                  cx={first.x * 1000}
                  cy={first.y * 1000}
                  r="8"
                  className="markpoint"
                />
              )}
              {boxes.map((b, i) => (
                <g key={i}>
                  <rect
                    x={(b.x - b.w / 2) * 1000}
                    y={(b.y - b.h / 2) * 1000}
                    width={1000 * b.w}
                    height={1000 * b.h}
                    stroke={
                      labels[i] == null
                        ? "#ffd84d"
                        : labels[i]
                          ? "#ff5a4f"
                          : "#2dff9a"
                    }
                    fill="#14253255"
                    strokeWidth="4"
                  />
                  <text
                    fill="white"
                    x={b.x * 1000}
                    y={b.y * 1000}
                    fontSize="21"
                    textAnchor="middle"
                  >
                    {i + 1}
                  </text>
                </g>
              ))}
            </svg>
          </div>
          <div className="row wrap">
            <Button
              variant="ghost"
              disabled={!canEdit}
              onClick={() => {
                if (first) point(undefined);
                else draw(boxes.slice(0, -1));
                mark([]);
              }}
            >
              Undo
            </Button>
            {!photo && file !== "camera" && (
              <Button
                variant="ghost"
                onClick={() => {
                  const v = vid.current;
                  if (v?.paused) void v.play();
                  else v?.pause();
                }}
              >
                Play / pause
              </Button>
            )}
            <Button
              disabled={!boxes.length || !canEdit}
              onClick={async () => {
                lock(true);
                set("Running CNN…");
                try {
                  const result = await predict(
                    (photo ? pic.current : vid.current)!,
                    boxes,
                  );
                  mark(result.map((b) => b.occupied));
                  set(
                    result.filter((b) => !b.occupied).length +
                      " free of " +
                      boxes.length +
                      " bays",
                  );
                } catch (e) {
                  set((e as Error).message);
                } finally {
                  lock(false);
                }
              }}
            >
              Analyze frame
            </Button>
            <Button
              disabled={busy || !boxes.length}
              onClick={() => {
                share(!sharing);
                set(
                  sharing
                    ? "Sharing paused. Restore the simulator to reopen reservations."
                    : "Connecting…",
                );
              }}
            >
              {sharing ? "Stop sharing" : "Share occupancy"}
            </Button>
          </div>
          <small>
            Keep this camera tab open while sharing. A stale feed pauses
            reservations. Green means available and red means occupied. Check the
            model on your lot before relying on it.
          </small>
        </>
      )}
      {msg && (
        <p className="notice info" role="status">
          {msg}
        </p>
      )}
    </div>
  );
}
