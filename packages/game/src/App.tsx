import { DataCenterView } from "./scene/DataCenterView";
import { Controls } from "./ui/Controls";
import { Finished } from "./ui/Finished";
import { NodeList } from "./ui/NodeList";
import { ScenarioPicker } from "./ui/ScenarioPicker";
import { TotalsReadout } from "./ui/TotalsReadout";
import { useUi } from "./store";

export function App() {
  const error = useUi((s) => s.error);
  return (
    <div className="app">
      <header>
        <h1>Uptown</h1>
        <p className="tagline">Keep your town up.</p>
      </header>
      <main>
        <section className="panel">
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
        </section>
        <section className="canvas">
          <DataCenterView />
        </section>
      </main>
    </div>
  );
}
