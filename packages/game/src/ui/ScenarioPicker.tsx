import { send, useUi } from "../store";

export function ScenarioPicker() {
  const scenarios = useUi((s) => s.scenarios);
  const current = useUi((s) => s.frame?.scenario);
  const scripted = useUi((s) => s.frame?.scriptedEvents ?? true);
  return (
    <div className="picker">
      <label>
        Scenario{" "}
        <select
          value={current?.id ?? ""}
          onChange={(e) => {
            const id = e.target.value;
            send((api) => api.loadScenario(id, { scriptedEvents: scripted }));
          }}
        >
          {scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.nodeCount} {s.nodeCount === 1 ? "node" : "nodes"})
            </option>
          ))}
        </select>
      </label>
      {current !== undefined && current.eventCount > 0 && (
        <label className="scripted">
          <input
            type="checkbox"
            checked={scripted}
            onChange={(e) => {
              const on = e.target.checked;
              send((api) =>
                api.loadScenario(current.id, { scriptedEvents: on }),
              );
            }}
          />
          Scripted events{" "}
          <small>
            (off: you make the {current.eventCount === 1 ? "change" : "changes"}{" "}
            yourself; restarts the run)
          </small>
        </label>
      )}
      {current !== undefined && current.description !== "" && (
        <p className="description">{current.description}</p>
      )}
    </div>
  );
}
