import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { report, watchErrors } from "./parking/report";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { Mark } from "./ui/Logo";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/shell.css";

// Only the Python service that marks the page keeps an error list.
const local = !!document.documentElement.dataset.local;
if (local) watchErrors();

const App = local || import.meta.env.VITE_ECOPARK_DASHBOARDS === "1"
  ? lazy(() => import("./parking/Local"))
  : lazy(async () => {
      await import("./index.css");
      return import("./App");
    });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary caught={local ? report : undefined}>
    <Suspense
      fallback={
        <div className="empty-state connecting" role="status">
          <Mark size={44} />
          <p>Loading EcoPark Vision…</p>
        </div>
      }
    >
      <App />
    </Suspense>
    </ErrorBoundary>
  </StrictMode>,
);
