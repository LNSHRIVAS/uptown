// The engineer panel: opens when the player clicks a node in the data
// center. A "what's happening here" line, sparklines of the last minute,
// the live metrics (plain label, technical name beside it) and the actions
// that node supports. Everything shown comes from the worker's frames
// through the pure functions in ui/engineer.ts; the buttons send player
// actions to the worker.
import { useEffect, useState } from "react";
import { theme } from "../scene/theme";
import { send, useUi } from "../store";
import {
  HISTORY_SECONDS,
  type NodeState,
  type PlayerAction,
} from "../worker-api";
import {
  metricRows,
  nodeInsight,
  sparkMax,
  sparkPath,
  sparkSeries,
} from "./engineer";
import { ms, rate } from "./format";
import { utilizationText } from "../scene/visuals";

const act = (action: PlayerAction) => send((api) => api.act(action));

export function EngineerPanel() {
  const selected = useUi((s) => s.selected);
  const frame = useUi((s) => s.frame);
  const close = () => useUi.getState().setSelected(null);

  useEffect(() => {
    if (selected === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  const node = frame?.nodes.find((n) => n.id === selected);
  if (frame === null || node === undefined) return null;
  const metrics = frame.snapshot?.nodes.find((n) => n.nodeId === node.id);
  const view = {
    snapshot: frame.snapshot,
    nodes: frame.nodes,
    map: frame.scenario.map,
  };
  const insight = nodeInsight(node, metrics, view);
  const series = sparkSeries(frame.history, node.id);
  const last = frame.history.at(-1)?.nodes[node.id];

  return (
    <aside className="engineer" aria-label={`Engineer panel: ${node.id}`}>
      <header className="engineer-head">
        <div>
          <h2>{node.id}</h2>
          <small>
            {node.component}
            {node.instances !== 1 && ` · ${node.instances} instances`}
          </small>
        </div>
        <button
          type="button"
          className="engineer-close"
          aria-label="Close the engineer panel"
          onClick={close}
        >
          ×
        </button>
      </header>
      <p className="insight" data-tone={insight.tone} role="status">
        {insight.text}
      </p>

      <div className="sparks">
        <Spark
          label="Busy"
          tech="utilization"
          values={series.utilization}
          max={sparkMax(series.utilization, 1)}
          color={theme.sparkline.colors.utilization}
          full={1}
          value={last === undefined ? "—" : utilizationText(last.utilization)}
        />
        <Spark
          label="Slowest responses"
          tech="latency p99"
          values={series.p99Ms}
          max={sparkMax(series.p99Ms, 1)}
          color={theme.sparkline.colors.latency}
          value={ms(last?.p99Ms ?? null)}
        />
        <Spark
          label="Failing"
          tech="errors"
          values={series.errorRate}
          max={sparkMax(series.errorRate, 1)}
          color={theme.sparkline.colors.errors}
          value={last === undefined ? "—" : rate(last.errorRate)}
        />
        <p className="spark-note">Last {HISTORY_SECONDS} simulated seconds</p>
      </div>

      <dl className="metrics">
        {metricRows(node, metrics).map((r) => (
          <div key={r.tech} data-tone={r.tone}>
            <dt>
              {r.label} <small>({r.tech})</small>
            </dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>

      <Actions node={node} />
    </aside>
  );
}

function Spark(props: {
  readonly label: string;
  readonly tech: string;
  readonly values: readonly (number | null)[];
  readonly max: number;
  readonly color: string;
  readonly value: string;
  /** Draw a dashed line at this value (100% busy). */
  readonly full?: number;
}) {
  const { width: w, height: h, strokeWidth } = theme.sparkline;
  const d = sparkPath(props.values, HISTORY_SECONDS, w, h, props.max);
  const fullY =
    props.full === undefined ? null : h - (props.full / props.max) * h;
  return (
    <div className="spark">
      <span className="spark-label">
        {props.label} <small>({props.tech})</small>
      </span>
      <svg
        width={w}
        height={h}
        viewBox={`${-strokeWidth} ${-strokeWidth} ${w + 2 * strokeWidth} ${h + 2 * strokeWidth}`}
        role="img"
        aria-label={`${props.label} over the last minute`}
      >
        {fullY !== null && (
          <line
            x1={0}
            x2={w}
            y1={fullY}
            y2={fullY}
            stroke={theme.sparkline.fullColor}
            strokeDasharray="3 3"
            strokeWidth={1}
          />
        )}
        <path
          d={d}
          fill="none"
          stroke={props.color}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
      <span className="spark-value">{props.value}</span>
    </div>
  );
}

/** The actions this node supports, and only those. */
function Actions({ node }: { readonly node: NodeState }) {
  return (
    <div className="engineer-actions">
      <div className="action-row">
        <span>
          Instances <small>(scale out)</small>
        </span>
        <span className="stepper">
          <button
            type="button"
            aria-label={`Remove an instance of ${node.id}`}
            disabled={node.instances === 0}
            onClick={() =>
              act({
                kind: "setInstances",
                node: node.id,
                instances: node.instances - 1,
              })
            }
          >
            −
          </button>
          <span className="count">{node.instances}</span>
          <button
            type="button"
            aria-label={`Add an instance of ${node.id}`}
            onClick={() =>
              act({
                kind: "setInstances",
                node: node.id,
                instances: node.instances + 1,
              })
            }
          >
            +
          </button>
        </span>
      </div>
      {node.hitRate !== null && <HitRateSlider node={node} />}
      <div className="action-buttons">
        {node.canIndex && (
          <button
            type="button"
            className={node.indexed ? "" : "primary"}
            onClick={() =>
              act({ kind: "setIndexed", node: node.id, indexed: !node.indexed })
            }
          >
            {node.indexed ? "Remove index" : "Add index"}
          </button>
        )}
        {node.canDropStale && (
          <button
            type="button"
            aria-pressed={node.dropStale}
            title="rack-timeout: drop requests that waited past the timeout before working on them"
            onClick={() =>
              act({
                kind: "setDropStale",
                node: node.id,
                dropStale: !node.dropStale,
              })
            }
          >
            {node.dropStale
              ? "✓ Dropping stale requests"
              : "Drop stale requests"}
          </button>
        )}
        <button
          type="button"
          className={node.down ? "primary" : "danger"}
          onClick={() =>
            act({ kind: "setDown", node: node.id, down: !node.down })
          }
        >
          {node.down ? "Turn on" : "Turn off"}
        </button>
      </div>
    </div>
  );
}

/**
 * The hit rate, within the range its component's source supports. It
 * shows the value while dragging and sends one action on release.
 */
function HitRateSlider({ node }: { readonly node: NodeState }) {
  const sourced = node.hitRateRange ?? { min: 0, max: 1 };
  // A scenario may set a hit rate outside the sourced range: keep it reachable.
  const range = {
    min: Math.min(sourced.min, node.hitRate ?? sourced.min),
    max: Math.max(sourced.max, node.hitRate ?? sourced.max),
  };
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? node.hitRate ?? 0;
  const commit = () => {
    if (draft === null) return;
    if (draft !== node.hitRate) {
      act({ kind: "setHitRate", node: node.id, hitRate: draft });
    }
    setDraft(null);
  };
  const what = node.cachedTypes.includes("read") ? "reads" : "static files";
  return (
    <label className="action-row slider">
      <span>
        Hit rate <small>(share of {what} answered here)</small>
      </span>
      <span className="slider-control">
        <input
          type="range"
          min={range.min}
          max={range.max}
          step={0.01}
          value={value}
          onChange={(e) => setDraft(Number(e.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <output>{Math.round(value * 100)}%</output>
      </span>
    </label>
  );
}
