import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";

const App = document.documentElement.dataset.local || import.meta.env.VITE_ECOPARK_DASHBOARDS === "1"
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
