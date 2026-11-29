import { useState } from "react";
import { send, startLevel, useUi } from "../store";
import { resetBuild } from "./builder/buildStore";

/** The picker's value for the level. */
const LEVEL = "level:rosa-bakery";
import { splitDescription } from "./description";

export function ScenarioPicker() {
  const scenarios = useUi((s) => s.scenarios);
  const current = useUi((s) => s.frame?.scenario);
  const scripted = useUi((s) => s.frame?.scriptedEvents ?? true);
  const level = useUi((s) => (s.frame?.level == null ? null : s.level));
  return (
    <div className="picker">
      <label>
        Scenario{" "}
        <select
          value={level !== null ? LEVEL : (current?.id ?? "")}
          onChange={(e) => {
            const id = e.target.value;
            resetBuild();
            useUi.setState({ answeredCall: null });
            if (id === LEVEL) {
              useUi.getState().setView("town");
              send(() => startLevel());
              return;
            }
            useUi.setState({ level: null });
            send((api) => api.loadScenario(id, { scriptedEvents: scripted }));
          }}
        >
          <option value={LEVEL}>
            Level 1: Rosa&rsquo;s bakery goes online
          </option>
          {scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.nodeCount} {s.nodeCount === 1 ? "node" : "nodes"})
            </option>
          ))}
        </select>
      </label>
      {level === null && current !== undefined && current.eventCount > 0 && (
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
      {level === null &&
        current !== undefined &&
        current.description !== "" && (
          <Description key={current.id} text={current.description} />
        )}
    </div>
  );
}

/** The scenario's first sentence, with "more" for the rest. */
function Description({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  const { first, rest } = splitDescription(text);
  return (
    <p className="description">
      {first}
      {rest !== "" && open && <> {rest}</>}
      {rest !== "" && (
        <>
          {" "}
          <button
            type="button"
            className="more"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? "less" : "more"}
          </button>
        </>
      )}
    </p>
  );
}
