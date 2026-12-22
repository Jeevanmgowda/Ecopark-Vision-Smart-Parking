import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { Mark } from "./ui/Logo";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/shell.css";

const App = document.documentElement.dataset.local || import.meta.env.VITE_ECOPARK_DASHBOARDS === "1"
  ? lazy(() => import("./parking/Local"))
  : lazy(async () => {
      await import("./index.css");
      return import("./App");
    });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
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
  </StrictMode>,
);
