// Node labels: plain DOM over the canvas, with the "×N" badge past the
// instance cap, the "off" sign while a node is down, "overloaded" past
// 100%, a broker's oldest message age, and the hovered node's tooltip
// with the real numbers (scene/visuals.ts writes them). LabelTracker (in
// the canvas) moves each one over its node every frame. They are DOM rather
// than drei's <Html>, which mounts a React root per label and fails to
// unmount it cleanly when a scenario switch remounts the scene.
import { useFrame } from "@react-three/fiber";
import type { CSSProperties, RefObject } from "react";
import { Vector3 } from "three";
import { useUi } from "../store";
import { instanceUnits, type PlacedNode, type SceneLayout } from "./layout";
import { theme } from "./theme";
import { ageText, isOverloaded, nodeTooltip } from "./visuals";

/** Each node's label element by node id, shared by the DOM and the tracker. */
export type LabelRegistry = RefObject<Map<string, HTMLDivElement>>;

export function NodeLabels({
  layout,
  labels,
}: {
  readonly layout: SceneLayout;
  readonly labels: LabelRegistry;
}) {
  return (
    <div style={overlay} aria-hidden="true">
      {layout.nodes.map((node) => (
        <NodeLabel key={node.id} node={node} labels={labels} />
      ))}
    </div>
  );
}

function NodeLabel({
  node,
  labels,
}: {
  readonly node: PlacedNode;
  readonly labels: LabelRegistry;
}) {
  const instances = useUi(
    (s) => s.frame?.nodes.find((n) => n.id === node.id)?.instances ?? 1,
  );
  const offline = useUi(
    (s) => s.frame?.nodes.find((n) => n.id === node.id)?.offline ?? false,
  );
  const metrics = useUi((s) =>
    s.frame?.snapshot?.nodes.find((n) => n.nodeId === node.id),
  );
  const hovered = useUi((s) => s.hovered === node.id);
  const units = instanceUnits(node.kind, instances);
  const broker = node.kind === "queue";
  const overloaded =
    metrics !== undefined && !metrics.down && isOverloaded(metrics.utilization);
  const age =
    broker && metrics !== undefined && metrics.queueDepth >= 0.5
      ? ageText(metrics.oldestMessageAgeMs)
      : null;
  return (
    <div
      ref={(el) => {
        if (el === null) return;
        labels.current.set(node.id, el);
        return () => {
          labels.current.delete(node.id);
        };
      }}
      data-height={units.top + theme.label.lift}
      className="node-label"
      style={hovered ? { ...labelRow, zIndex: 10 } : labelRow}
    >
      <span style={label}>{node.id}</span>
      {units.badge !== null && <span style={badge}>×{units.badge}</span>}
      {offline && <span style={offSign}>off</span>}
      {overloaded && <span style={overloadSign}>overloaded</span>}
      {age !== null && <span style={ageSign}>oldest {age}</span>}
      {hovered && (
        <div className="node-tooltip" style={tooltip} role="tooltip">
          <strong>{node.id}</strong> <small>{node.name}</small>
          {nodeTooltip(metrics, { broker }).map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Keeps every label over its node as the camera pans and zooms. */
export function LabelTracker({
  layout,
  labels,
}: {
  readonly layout: SceneLayout;
  readonly labels: LabelRegistry;
}) {
  const at = new Vector3();
  useFrame(({ camera, size }) => {
    for (const node of layout.nodes) {
      const el = labels.current.get(node.id);
      if (el === undefined) continue;
      at.set(node.x, Number(el.dataset["height"] ?? 0), node.z).project(camera);
      const x = ((at.x + 1) / 2) * size.width;
      const y = ((1 - at.y) / 2) * size.height;
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      // The tooltip opens towards the middle, so it stays on screen.
      el.dataset["side"] = x > size.width * 0.6 ? "left" : "right";
      el.style.visibility = "visible";
    }
  });
  return null;
}

const overlay: CSSProperties = {
  position: "absolute",
  inset: 0,
  overflow: "hidden",
  pointerEvents: "none",
};
const labelRow: CSSProperties = {
  position: "absolute",
  left: 0,
  top: 0,
  // Hidden until the tracker has placed it.
  visibility: "hidden",
  display: "flex",
  gap: 4,
  alignItems: "center",
  whiteSpace: "nowrap",
  fontFamily: "system-ui, sans-serif",
  fontSize: theme.label.fontPx,
  userSelect: "none",
};
const pill: CSSProperties = {
  padding: "1px 6px",
  borderRadius: 999,
  lineHeight: 1.4,
};
const label: CSSProperties = {
  ...pill,
  color: theme.colors.labelText,
  background: theme.colors.labelBackground,
  border: `1px solid ${theme.colors.labelBorder}`,
};
const badge: CSSProperties = {
  ...pill,
  color: theme.colors.badgeText,
  background: theme.colors.badgeBackground,
  fontWeight: 600,
};
const overloadSign: CSSProperties = {
  ...pill,
  color: theme.colors.offText,
  background: theme.heat.roofColor,
  fontWeight: 700,
  fontSize: theme.label.fontPx - 2,
};
const ageSign: CSSProperties = {
  ...pill,
  color: theme.colors.labelText,
  background: theme.colors.ageBackground,
  fontSize: theme.label.fontPx - 1,
  fontVariantNumeric: "tabular-nums",
};
const tooltip: CSSProperties = {
  // Beside the label, clear of the node under it (style.css picks the side).
  position: "absolute",
  top: 0,
  padding: "6px 9px",
  borderRadius: 8,
  background: theme.colors.tooltipBackground,
  color: theme.colors.tooltipText,
  fontSize: theme.label.fontPx,
  lineHeight: 1.45,
  fontVariantNumeric: "tabular-nums",
  boxShadow: "0 4px 14px rgba(0,0,0,0.18)",
  whiteSpace: "nowrap",
  zIndex: 2,
};
const offSign: CSSProperties = {
  ...pill,
  color: theme.colors.offText,
  background: theme.colors.offBackground,
  fontWeight: 700,
  textTransform: "uppercase",
  fontSize: theme.label.fontPx - 2,
  letterSpacing: 0.5,
};
