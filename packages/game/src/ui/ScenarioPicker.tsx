import { send, useUi } from "../store";

export function ScenarioPicker() {
  const scenarios = useUi((s) => s.scenarios);
  const current = useUi((s) => s.frame?.scenario);
  return (
    <div className="picker">
      <label>
        Scenario{" "}
        <select
          value={current?.id ?? ""}
          onChange={(e) => {
            const id = e.target.value;
            send((api) => api.loadScenario(id));
          }}
        >
          {scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.nodeCount} {s.nodeCount === 1 ? "node" : "nodes"})
            </option>
          ))}
        </select>
      </label>
      {current !== undefined && current.description !== "" && (
        <p className="description">{current.description}</p>
      )}
    </div>
  );
}
