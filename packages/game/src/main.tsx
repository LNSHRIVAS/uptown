import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./style.css";
import { startUp, useUi } from "./store";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

startUp().catch((e: unknown) =>
  useUi.getState().setError(e instanceof Error ? e.message : String(e)),
);
