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
import {
  instanceUnits,
  nodeExtent,
  tooltipPlacement,
  type PlacedNode,
  type SceneLayout,
} from "./layout";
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
      <NodeTooltip layout={layout} labels={labels} />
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
      <span style={label}>{node.kind === "door" ? node.name : node.id}</span>
      {units.badge !== null && <span style={badge}>×{units.badge}</span>}
      {offline && <span style={offSign}>off</span>}
      {overloaded && <span style={overloadSign}>overloaded</span>}
      {age !== null && <span style={ageSign}>oldest {age}</span>}
    </div>
  );
}

/** The registry key of the hovered node's tooltip. */
const TOOLTIP = "\u0000tooltip";

/**
 * The hovered node's tooltip with its real numbers. LabelTracker places it
 * beside the node's box on screen (tooltipPlacement), never over it.
 */
function NodeTooltip({
  layout,
  labels,
}: {
  readonly layout: SceneLayout;
  readonly labels: LabelRegistry;
}) {
  const hovered = useUi((s) => s.hovered);
  const node = layout.nodes.find((n) => n.id === hovered);
  const metrics = useUi((s) =>
    s.frame?.snapshot?.nodes.find((n) => n.nodeId === hovered),
  );
  if (node === undefined) return null;
  return (
    <div
      ref={(el) => {
        if (el === null) return;
        labels.current.set(TOOLTIP, el);
        return () => {
          labels.current.delete(TOOLTIP);
        };
      }}
      data-node={node.id}
      className="node-tooltip"
      style={tooltip}
      role="tooltip"
    >
      <strong>{node.id}</strong> <small>{node.name}</small>
      {nodeTooltip(metrics, { broker: node.kind === "queue" }).map((line) => (
        <div key={line}>{line}</div>
      ))}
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
    const toScreen = (x: number, y: number, z: number) => {
      at.set(x, y, z).project(camera);
      return {
        x: ((at.x + 1) / 2) * size.width,
        y: ((1 - at.y) / 2) * size.height,
      };
    };
    for (const node of layout.nodes) {
      const el = labels.current.get(node.id);
      if (el === undefined) continue;
      const p = toScreen(node.x, Number(el.dataset["height"] ?? 0), node.z);
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`;
      el.style.visibility = "visible";
    }
    // The tooltip goes beside the hovered node's box (its units and its
    // label), never over it.
    const tip = labels.current.get(TOOLTIP);
    const node = layout.nodes.find((n) => n.id === tip?.dataset["node"]);
    if (tip === undefined || node === undefined) return;
    const instances =
      useUi.getState().frame?.nodes.find((n) => n.id === node.id)?.instances ??
      1;
    const { min, max } = nodeExtent(node.kind, instances);
    const box = {
      left: Infinity,
      top: Infinity,
      right: -Infinity,
      bottom: -Infinity,
    };
    for (const x of [min.x, max.x])
      for (const y of [min.y, max.y])
        for (const z of [min.z, max.z]) {
          const p = toScreen(node.x + x, y, node.z + z);
          box.left = Math.min(box.left, p.x);
          box.right = Math.max(box.right, p.x);
          box.top = Math.min(box.top, p.y);
          box.bottom = Math.max(box.bottom, p.y);
        }
    const place = tooltipPlacement(
      box,
      { width: tip.offsetWidth, height: tip.offsetHeight },
      size,
    );
    tip.style.transform = `translate(${place.left}px, ${place.top}px)`;
    tip.dataset["side"] = place.side;
    tip.style.visibility = "visible";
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
  // Beside the node, never over it: LabelTracker places it.
  position: "absolute",
  left: 0,
  top: 0,
  visibility: "hidden",
  pointerEvents: "none",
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
