/** Sends pictures from this device's camera to the detector. It outlives the Camera page, so
    the administrator can use the other admin pages while it runs. */
import { useSyncExternalStore } from "react";
import { api } from "./api";

type State = { on: boolean; error: string };
let state: State = { on: false, error: "" };
let stream: MediaStream | undefined;
let run = 0;
const listeners = new Set<() => void>();
const RESUME = "eco-webcam";
const EVERY = 300; // ms between pictures, if the connection keeps up
const LANES = 3; // pictures on their way at once, so distance to the server does not set the pace
const WIDTH = 960;

function tell(next: State) {
  state = next;
  listeners.forEach((f) => f());
}
export const useWebcam = () =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => state,
  );

const reasons: Record<string, string> = {
  NotAllowedError:
    "Camera access is blocked. Allow it in the browser’s site settings, then connect again.",
  NotFoundError: "No camera was found on this device.",
  NotReadableError:
    "The camera is busy. Close other apps that use it, then connect again.",
};

export function stopWebcam(error = "") {
  run++;
  stream?.getTracks().forEach((t) => t.stop());
  stream = undefined;
  sessionStorage.removeItem(RESUME);
  tell({ on: false, error });
}

/** Opens the camera and resolves once the server has its first picture. */
export async function startWebcam() {
  stopWebcam();
  const turn = run;
  if (!navigator.mediaDevices?.getUserMedia)
    throw Error("This browser cannot open the camera here. Use an https address.");
  let opened: MediaStream;
  try {
    opened = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1280 } },
      audio: false,
    });
  } catch (e) {
    throw Error(
      reasons[(e as DOMException).name] || "The camera could not start. Try again.",
      { cause: e },
    );
  }
  if (turn !== run) {
    opened.getTracks().forEach((t) => t.stop());
    throw Error("The camera was stopped.");
  }
  stream = opened;
  opened.getVideoTracks()[0].onended = () =>
    turn === run && stopWebcam("The camera was disconnected.");
  const video = document.createElement("video");
  video.muted = video.playsInline = true;
  video.srcObject = opened;
  const canvas = document.createElement("canvas");
  async function send() {
    const scale = Math.min(1, WIDTH / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const taken = Date.now() / 1000;
    canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((done) =>
      canvas.toBlob(done, "image/jpeg", 0.8),
    );
    if (!jpeg) throw Error("The camera gave no picture.");
    const form = new FormData();
    form.set("picture", jpeg, "picture.jpg");
    form.set("taken", String(taken)); // replies can overtake each other; the server keeps the newest
    return (await api("webcam", form)).used as boolean;
  }
  try {
    await video.play();
    await send();
  } catch (e) {
    if (turn === run) stopWebcam();
    throw e;
  }
  if (turn !== run) throw Error("The camera was stopped.");
  sessionStorage.setItem(RESUME, "1");
  tell({ on: true, error: "" });
  void (async () => {
    let failed = 0,
      wanted = performance.now();
    const flying = new Set<Promise<void>>();
    async function one() {
      try {
        const used = await send();
        if (turn !== run) return;
        failed = 0;
        if (used) wanted = performance.now();
        else if (performance.now() - wanted > 15000)
          stopWebcam("The camera stopped because another source was connected.");
      } catch (e) {
        if (turn !== run) return;
        // One lost picture is normal on a phone connection; a run of them is not.
        if (++failed >= 5) stopWebcam((e as Error).message);
      }
    }
    while (turn === run) {
      const began = performance.now();
      const picture = one().finally(() => flying.delete(picture));
      flying.add(picture);
      // After a failure, go back to one at a time.
      if (failed || flying.size >= LANES) await Promise.race(flying);
      await new Promise((r) =>
        setTimeout(r, failed ? 1000 : Math.max(0, EVERY - performance.now() + began)),
      );
    }
  })();
}

/** Continue after the page reloads to show the lot the camera was connected to. */
export function resumeWebcam() {
  if (state.on || stream || !sessionStorage.getItem(RESUME)) return;
  startWebcam().catch((e: Error) => stopWebcam(e.message));
}
