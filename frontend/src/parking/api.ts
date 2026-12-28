export const route = location.pathname;
export const display = route === "/display";
export const admin = ["/admin", "/staff"].includes(route);
export const hosted = import.meta.env.VITE_ECOPARK_HOSTED === "1";
export const lot = hosted
  ? "demo"
  : new URLSearchParams(location.search).get("lot") || "demo";
export const lots: Record<string, string> = {
  demo: "Demo lot",
  replay: "Camera replay",
  live: "Live camera",
};
export const link = (to: string) => to + "?lot=" + lot;

export const clock = (ts: number) =>
  new Date(ts * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
export const day = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
/** The time alone for today, with the date for any other day. */
export const moment = (ts: number, now: number) =>
  new Date(ts * 1000).toDateString() === new Date(now * 1000).toDateString()
    ? clock(ts)
    : day(ts);
export const countdown = (seconds: number) => {
  const n = Math.max(0, Math.ceil(seconds));
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
};
export const percent = (x: number) => (100 * x).toFixed(1) + "%";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
/** Turns the service's list of rejected fields into a sentence. */
function rejected(detail: unknown) {
  const first = Array.isArray(detail) && detail[0];
  if (!first?.msg) return "Check the details and try again.";
  const field = String(first.loc?.at(-1) ?? "")
    .replace(/([A-Z])/g, " $1")
    .toLowerCase();
  const name = field && field[0].toUpperCase() + field.slice(1);
  return `${name}: ${first.msg[0].toLowerCase()}${first.msg.slice(1)}.`;
}

/** Reading twice is harmless, so a dropped connection or a waking server gets two more tries.
    Changes are never repeated: the first one may have worked. */
export async function api(path: string, body?: object, signal?: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call(path, body, signal);
    } catch (e) {
      const passing = e instanceof ApiError && [0, 502, 503, 504].includes(e.status);
      if (body || signal || !passing || attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 400 * 3 ** attempt));
    }
  }
}
async function call(path: string, body?: object, signal?: AbortSignal) {
  const form = body instanceof FormData;
  let res: Response;
  try {
    res = await fetch("/local/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "X-Eco": "1",
        ...(!form ? { "Content-Type": "application/json" } : {}),
      },
      body: form ? body : JSON.stringify(body),
      signal: signal || AbortSignal.timeout(12000),
    });
  } catch {
    throw new ApiError(
      "The parking service did not answer. Check the connection and try again.",
      0,
    );
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(
      typeof err.detail === "string"
        ? err.detail
        : rejected(err.detail),
      res.status,
    );
  }
  return res.json();
}

/** "camera_demo_ufpr05_sunny_2013-04-09.mp4" reads as "UFPR05 sunny, 2013-04-09 (demo)". */
export const recording = (file: string) => {
  const m = file.match(/^(?:camera_(\w+?)|pklot)_([a-z]+\d*)_([a-z]+)_(\d{4}-\d\d-\d\d)\.\w+$/i);
  return m
    ? `${m[2].toUpperCase()} ${m[3]}, ${m[4]}${m[1] ? ` (${m[1]})` : ""}`
    : file;
};
