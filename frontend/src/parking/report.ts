import { ApiError } from "./api";

/* Sends failures the visitor's browser hits to the administrator's error list.
   No page address, account or form content is included. */
let sent = 0;
const seen = new Set<string>();

export function report(error: unknown, place = location.pathname) {
  // The interface already explains service errors, and the server records its own.
  if (error instanceof ApiError) return;
  const e = error instanceof Error ? error : new Error(String(error));
  if (e.name === "AbortError" || e.message.includes("ResizeObserver loop")) return;
  const key = e.name + e.message + place;
  if (seen.has(key) || sent >= 5) return;
  seen.add(key);
  sent++;
  void fetch("/local/errors", {
    method: "POST",
    keepalive: true,
    headers: { "X-Eco": "1", "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: e.name.slice(0, 60),
      place: place.slice(0, 120),
      message: e.message.slice(0, 400),
    }),
  }).catch(() => undefined);
}

/** A tab opened before a release asks for files that no longer exist. Load the new release once. */
function reloadOnce(event: Event) {
  const last = Number(sessionStorage.getItem("eco-reload") || 0);
  if (Date.now() - last < 60_000) return; // it did not help, so let the error screen explain
  sessionStorage.setItem("eco-reload", String(Date.now()));
  event.preventDefault();
  location.reload();
}

export function watchErrors() {
  window.addEventListener("vite:preloadError", reloadOnce);
  window.addEventListener("error", (e) => e.error && report(e.error));
  window.addEventListener("unhandledrejection", (e) => report(e.reason));
}
