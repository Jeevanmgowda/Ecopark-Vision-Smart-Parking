import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
const system = () => window.matchMedia?.("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function read(): Theme {
  try {
    const v =
      localStorage.getItem("theme") || localStorage.getItem("parksense-theme");
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}
let choice = read();
const isDark = () =>
  choice === "dark" || (choice === "system" && !!system()?.matches);
function apply() {
  document.documentElement.dataset.theme = isDark() ? "dark" : "light";
  listeners.forEach((f) => f());
}
system()?.addEventListener("change", apply);
// Another tab changed the preference.
window.addEventListener("storage", (e) => {
  if (e.key === "theme") {
    choice = read();
    apply();
  }
});

export function setTheme(next: Theme) {
  choice = next;
  try {
    localStorage.setItem("theme", next);
    localStorage.removeItem("parksense-theme");
  } catch {
    /* applies to this page only */
  }
  apply();
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};
export const useTheme = () => useSyncExternalStore(subscribe, () => choice);
export const useDark = () => useSyncExternalStore(subscribe, isDark);
