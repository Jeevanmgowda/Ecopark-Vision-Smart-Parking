import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";

const App = document.documentElement.dataset.local
  ? lazy(() => import("./parking/Local"))
  : lazy(async () => {
      await import("./index.css");
      return import("./App");
    });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback="Loading parking data…">
      <App />
    </Suspense>
  </StrictMode>,
);
