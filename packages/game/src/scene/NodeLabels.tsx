// Node labels: plain DOM over the canvas, with the "×N" badge past the
// instance cap and the "off" sign while a node is down. LabelTracker (in
// the canvas) moves each one over its node every frame. They are DOM rather
// than drei's <Html>, which mounts a React root per label and fails to
// unmount it cleanly when a scenario switch remounts the scene.
import { useFrame } from "@react-three/fiber";
import type { CSSProperties, RefObject } from "react";
import { Vector3 } from "three";
import { useUi } from "../store";
import { instanceUnits, type PlacedNode, type SceneLayout } from "./layout";
import { theme } from "./theme";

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
  const units = instanceUnits(node.kind, instances);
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
      style={labelRow}
    >
      <span style={label}>{node.id}</span>
      {units.badge !== null && <span style={badge}>×{units.badge}</span>}
      {offline && <span style={offSign}>off</span>}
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
const offSign: CSSProperties = {
  ...pill,
  color: theme.colors.offText,
  background: theme.colors.offBackground,
  fontWeight: 700,
  textTransform: "uppercase",
  fontSize: theme.label.fontPx - 2,
  letterSpacing: 0.5,
};
