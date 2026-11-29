import { send, useUi } from "../store";
import type { PlayerAction } from "../worker-api";

const act = (action: PlayerAction) => send((api) => api.act(action));

export function NodeList() {
  const nodes = useUi((s) => s.frame?.nodes);
  const actionCount = useUi((s) => s.frame?.actionCount ?? 0);
  if (nodes === undefined) return null;
  return (
    <div className="nodes">
      <h2>Nodes</h2>
      <ul>
        {nodes.map((n) => (
          <li key={n.id}>
            <span className="node-name">
              {n.id} <small>{n.component}</small>
            </span>
            <span className="node-actions">
              <button
                type="button"
                aria-label={`Remove an instance of ${n.id}`}
                disabled={n.instances === 0}
                onClick={() =>
                  act({
                    kind: "setInstances",
                    node: n.id,
                    instances: n.instances - 1,
                  })
                }
              >
                −
              </button>
              <span className="count">{n.instances}×</span>
              <button
                type="button"
                aria-label={`Add an instance of ${n.id}`}
                onClick={() =>
                  act({
                    kind: "setInstances",
                    node: n.id,
                    instances: n.instances + 1,
                  })
                }
              >
                +
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={n.down}
                  onChange={(e) =>
                    act({ kind: "setDown", node: n.id, down: e.target.checked })
                  }
                />
                down
              </label>
              {n.canIndex && (
                <label>
                  <input
                    type="checkbox"
                    checked={n.indexed}
                    onChange={(e) =>
                      act({
                        kind: "setIndexed",
                        node: n.id,
                        indexed: e.target.checked,
                      })
                    }
                  />
                  indexed
                </label>
              )}
              {n.canDropStale && (
                <label>
                  <input
                    type="checkbox"
                    checked={n.dropStale}
                    onChange={(e) =>
                      act({
                        kind: "setDropStale",
                        node: n.id,
                        dropStale: e.target.checked,
                      })
                    }
                  />
                  rack-timeout
                </label>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="log">Player actions logged: {actionCount}</p>
    </div>
  );
}
