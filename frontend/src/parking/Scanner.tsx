import { useEffect, useId, useRef, useState } from "react";
import { ScanLine, X } from "lucide-react";
import { Button } from "../ui/Button";

/** Reads a QR with the camera, from a photo, or a code typed by hand. */
export default function Scanner({
  submit,
  staff = false,
}: {
  submit: (code: string) => unknown;
  staff?: boolean;
}) {
  const [fail, error] = useState("");
  const [open, toggle] = useState(false);
  const [busy, wait] = useState(false);
  // Without a camera there is nothing to aim, so only the photo option stays.
  const [blind, noCamera] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  async function check(code: string) {
    wait(true);
    try {
      await submit(code);
    } finally {
      wait(false);
    }
  }
  const send = useRef(check);
  useEffect(() => {
    send.current = check;
  });
  useEffect(() => {
    if (!open) return;
    // The decoder is only needed once someone scans.
    const decoder = import("jsqr").then((m) => m.default);
    let ended = false,
      stream: MediaStream | undefined;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    async function read(src: CanvasImageSource, w: number, h: number) {
      const jsQR = await decoder;
      const scale = Math.min(1, 900 / w);
      canvas.width = w * scale;
      canvas.height = h * scale;
      ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
      const code = jsQR(
        ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        canvas.width,
        canvas.height,
      );
      if (code && !ended) {
        ended = true; // one scan, one check-in
        toggle(false);
        const gate = code.data.match(/#check=(\d{6})$/)?.[1];
        if (staff && gate)
          error("That is the entrance QR. Scan the QR on the driver’s pass.");
        else if (!staff && !gate)
          error("That is not the entrance QR. Scan the one on the entrance display.");
        else void send.current(gate || code.data);
        return true;
      }
      return false;
    }
    const picker = file.current!;
    picker.onchange = async () => {
      if (!picker.files?.[0]) return;
      try {
        const img = await createImageBitmap(picker.files[0]);
        if (!(await read(img, img.width, img.height)))
          error("No QR found in that photo. Move closer and try again.");
        img.close();
      } catch {
        error("That file could not be read as a photo.");
      }
    };
    if (navigator.mediaDevices?.getUserMedia)
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: "environment" } })
        .then((s) => {
          if (ended) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          stream = s;
          if (video.current) video.current.srcObject = s;
        })
        .catch((e: DOMException) => {
          if (ended) return;
          noCamera(true);
          error(
            e.name === "NotAllowedError"
              ? "Camera access is blocked. Allow it in the browser’s site settings, or use a photo or the code below."
              : e.name === "NotFoundError"
                ? "No camera found. Use a photo or the code below."
                : "The camera could not start. Close other apps that use it, or use a photo or the code below.",
          );
        });
    else {
      noCamera(true);
      error("This browser cannot open the camera here. Use a photo or the code below.");
    }
    const timer = setInterval(() => {
      const v = video.current;
      if (v?.videoWidth)
        read(v, v.videoWidth, v.videoHeight).catch(() => {
          clearInterval(timer);
          error("The scanner could not load. Type the code below instead.");
        });
    }, 300);
    return () => {
      ended = true;
      clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open, staff]);
  return (
    <div className="stack scanner">
      {open && (
        <div className="stack tight">
          {!blind && (
            <>
              <div className="viewfinder">
                <video muted playsInline autoPlay ref={video} aria-label="Camera view" />
                <span aria-hidden="true" />
              </div>
              <p className="muted">
                Hold the {staff ? "driver’s QR" : "entrance QR"} inside the
                frame. It is read automatically.
              </p>
            </>
          )}
          <label className="field">
            Use a photo instead
            <input
              ref={file}
              id="qrfile"
              className="input"
              type="file"
              capture="environment"
              accept="image/*"
            />
          </label>
        </div>
      )}
      {fail && (
        <p className="notice bad" role="alert">
          {fail}
        </p>
      )}
      <Button
        variant={open ? "ghost" : staff ? "primary" : "soft"}
        className={"btn-block" + (staff ? " btn-lg" : "")}
        busy={busy}
        onClick={() => {
          error("");
          noCamera(false);
          toggle(!open);
        }}
      >
        {!busy && (open ? <X /> : <ScanLine />)}
        {busy
          ? "Checking…"
          : open
            ? "Close scanner"
            : staff
              ? "Scan driver pass"
              : "Scan entrance QR"}
      </Button>
      <form
        className="stack tight"
        onSubmit={(e) => {
          e.preventDefault();
          const code = String(new FormData(e.currentTarget).get("code")).trim();
          e.currentTarget.reset();
          void check(code);
        }}
      >
        <label className="field" htmlFor={id}>
          {staff ? "Or type the pass code" : "Or type the 6-digit gate code"}
        </label>
        <div className="row">
          <input
            id={id}
            className="input grow"
            required
            name="code"
            aria-label="Check-in code"
            inputMode={staff ? "text" : "numeric"}
            autoCapitalize="none"
            spellCheck={false}
            autoComplete="off"
          />
          <Button type="submit" variant="ghost" busy={busy}>
            Verify
          </Button>
        </div>
      </form>
    </div>
  );
}
