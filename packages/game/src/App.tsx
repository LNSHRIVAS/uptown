import { DataCenterView } from "./scene/DataCenterView";
import { Controls } from "./ui/Controls";
import { Finished } from "./ui/Finished";
import { Hud } from "./ui/Hud";
import { NodeList } from "./ui/NodeList";
import { ScenarioPicker } from "./ui/ScenarioPicker";
import { TotalsReadout } from "./ui/TotalsReadout";
import { useUi } from "./store";

// The scene is the main view and fills the window. The brand and the HUD
// float over it; the controls are a slim side panel that slides away. On a
// wide window the open panel docks beside the scene, so nothing hides
// behind it; on a narrow one it slides over the scene, closed at first.
export function App() {
  const error = useUi((s) => s.error);
  const open = useUi((s) => s.panelOpen);
  const setOpen = useUi((s) => s.setPanelOpen);
  return (
    <div className="app" data-panel={open ? "open" : "closed"}>
      <section className="canvas">
        <DataCenterView />
      </section>
      <header className="brand">
        <h1>Uptown</h1>
        <p className="tagline">Keep your town up.</p>
      </header>
      <Hud />
      <button
        type="button"
        className="panel-toggle"
        aria-expanded={open}
        aria-controls="panel"
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide controls ›" : "‹ Controls"}
      </button>
      <aside id="panel" className="panel" data-open={open} inert={!open}>
        <ScenarioPicker />
        <Controls />
        <Finished />
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <TotalsReadout />
        <NodeList />
      </aside>
    </div>
  );
}
