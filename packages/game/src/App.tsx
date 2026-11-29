import { DataCenterView } from "./scene/DataCenterView";
import { TownView } from "./scene/town/TownView";
import { Controls } from "./ui/Controls";
import { EngineerPanel } from "./ui/EngineerPanel";
import { Finished } from "./ui/Finished";
import { Hud } from "./ui/Hud";
import { NodeList } from "./ui/NodeList";
import { QualityPicker } from "./ui/QualityPicker";
import { ScenarioPicker } from "./ui/ScenarioPicker";
import { TotalsReadout } from "./ui/TotalsReadout";
import { useUi } from "./store";
import { BuildButton, BuildUi } from "./ui/builder/BuildUi";
import { closeBuild, useBuild } from "./ui/builder/buildStore";
import { LessonBook, LessonBookButton, LevelUi } from "./ui/level/LevelUi";

// The scene always fills the window: the town by default, the data center
// once the player clicks its building (the camera zooms in, the roof lifts
// and the data center view fades in over it). The brand and the HUD float
// along the top; the controls panel and the engineer panel float over the
// scene, collapsed at first, and never squeeze it.
export function App() {
  const error = useUi((s) => s.error);
  const open = useUi((s) => s.panelOpen);
  const setOpen = useUi((s) => s.setPanelOpen);
  const view = useUi((s) => s.view);
  const building = useBuild((s) => s.active);
  const engineer = useUi(
    (s) =>
      s.selected !== null &&
      s.frame?.nodes.some((n) => n.id === s.selected) === true,
  );
  return (
    <div
      className="app"
      data-panel={open ? "open" : "closed"}
      data-engineer={engineer && !building ? "open" : "closed"}
      data-view={view}
      data-building={building}
    >
      <section className="canvas">
        <TownView active={view !== "datacenter"} />
        <DataCenterLayer />
      </section>
      <header className="brand">
        <h1>Uptown</h1>
        <p className="tagline">Keep your town up.</p>
      </header>
      <Hud />
      <LessonBookButton />
      <Hint />
      <LevelUi />
      {view === "datacenter" && !building && <EngineerPanel />}
      {view === "datacenter" && <BuildUi />}
      {view === "datacenter" && !building && (
        <div className="dc-actions">
          <button
            type="button"
            className="back-to-town"
            onClick={() => {
              closeBuild();
              useUi.getState().setView("leaving");
            }}
          >
            ‹ Back to town
          </button>
          <BuildButton />
        </div>
      )}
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
        <QualityPicker />
      </aside>
      <LessonBook />
    </div>
  );
}

/**
 * The data center view, over the town: mounted once the zoom has landed
 * inside the building, it fades in (style.css) and fades out again as the
 * camera pulls back, and is gone in the town.
 */
function DataCenterLayer() {
  const view = useUi((s) => s.view);
  if (view !== "datacenter" && view !== "leaving") return null;
  return (
    <div className="dc-layer" data-leaving={view === "leaving"}>
      <DataCenterView />
    </div>
  );
}

/** The opening hint, in the town until the player goes inside (or closes it). */
function Hint() {
  const done = useUi((s) => s.hintDone);
  const view = useUi((s) => s.view);
  const id = useUi((s) => s.frame?.scenario.id);
  if (done || view !== "town" || id !== "missing-index") return null;
  return (
    <div className="hint" role="note">
      <span>
        The bakery&rsquo;s website is slow. Look inside the data center.
      </span>
      <button
        type="button"
        aria-label="Dismiss hint"
        onClick={() => useUi.getState().setHintDone(true)}
      >
        ×
      </button>
    </div>
  );
}
