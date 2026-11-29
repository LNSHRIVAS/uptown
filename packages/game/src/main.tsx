import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./style.css";
import { sim, startUp, useUi } from "./store";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

startUp().catch((e: unknown) =>
  useUi.getState().setError(e instanceof Error ? e.message : String(e)),
);

// Dev only: a handle for the screenshot and clip scripts (docs/media), which
// step the simulation frame by frame. Not in production builds.
if (import.meta.env.DEV)
  (window as unknown as Record<string, unknown>)["__uptown"] = { sim, useUi };
