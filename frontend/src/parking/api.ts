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
export async function api(path: string, body?: object, signal?: AbortSignal) {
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
        : "Check the details and try again.",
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
