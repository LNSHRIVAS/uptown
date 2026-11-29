// Build mode on the floor: the door the service's townsfolk come in by,
// the see-through block where a dragged card will stand, and invisible
// hit strips along the cables so a cable is easy to click. Every look is
// in theme.ts (build); the edits are in ui/builder.
import type { ThreeEvent } from "@react-three/fiber";
import { RoundedBox } from "@react-three/drei";
import { useUi } from "../store";
import { clickPiece, select, useBuild } from "../ui/builder/buildStore";
import { BUILD_ROOM, nearestFree } from "../ui/builder/edits";
import { DOOR } from "../worker-api";
import {
  instanceUnits,
  toWorld,
  type PlacedNode,
  type SceneLayout,
} from "./layout";
import { SelectionRing } from "./NodeBlock";
import { kindStyle, theme } from "./theme";

const stop = (e: ThreeEvent<MouseEvent>) => {
  e.stopPropagation();
  return e.delta <= theme.selection.clickSlopPx;
};

/**
 * The door in the back-left wall (−u), with a mat in front of it on the
 * floor where its cable starts. Clicking it while building selects it,
 * to connect it to the piece that should answer its traffic.
 */
export function DoorPiece({ node }: { readonly node: PlacedNode }) {
  const d = theme.build.door;
  const selected = useBuild((s) => s.selection?.kind === "door");
  const cell = theme.grid.cellSize;
  // The wall's inner face, behind the door node.
  const wallU = BUILD_ROOM.minU * cell;
  const t = theme.room.wallThickness;
  const doorAt = toWorld({ u: wallU - t / 2, v: node.v });
  return (
    <group
      onClick={(e) => {
        if (!stop(e)) return;
        if (useBuild.getState().active) clickPiece(DOOR);
      }}
      onPointerOver={(e) => {
        e.stopPropagation();
        useUi.getState().setHovered(null);
      }}
    >
      {/* The doorway: a frame standing in the wall, taller than it. */}
      <group position={[doorAt.x, 0, doorAt.z]}>
        <mesh position={[0, d.height / 2, 0]} castShadow>
          <boxGeometry args={[t + 0.08, d.height, d.width + 0.24]} />
          <meshStandardMaterial color={d.frame} roughness={0.8} />
        </mesh>
        <mesh position={[0.02, d.height / 2 - 0.04, 0]}>
          <boxGeometry args={[t + 0.1, d.height - 0.12, d.width]} />
          <meshStandardMaterial color={d.panel} roughness={0.7} />
        </mesh>
        <mesh position={[t / 2 + 0.08, d.height / 2 - 0.05, d.width / 2 - 0.2]}>
          <sphereGeometry args={[0.06, 12, 8]} />
          <meshStandardMaterial color={d.knob} roughness={0.4} />
        </mesh>
      </group>
      {/* The mat inside, where the door's cable starts. */}
      <mesh
        position={[
          (wallU + node.u) / 2,
          theme.room.tileThickness + 0.01,
          node.z,
        ]}
        receiveShadow
      >
        <boxGeometry args={[node.u - wallU, 0.02, d.width]} />
        <meshStandardMaterial color={d.mat} roughness={1} />
      </mesh>
      {selected && (
        <group position={[node.x, 0, node.z]}>
          <SelectionRing radius={d.width / 2} />
        </group>
      )}
    </group>
  );
}

/** The ghost of a dragged card and the cables' hit strips, while building. */
export function BuildFloor({ layout }: { readonly layout: SceneLayout }) {
  const active = useBuild((s) => s.active);
  if (!active) return null;
  return (
    <>
      <Ghost />
      {layout.cables.map((c) => (
        <CableHit key={`${c.from}>${c.to}`} cable={c} />
      ))}
    </>
  );
}

/** Where the dragged card will stand: the nearest free tile to the pointer. */
function Ghost() {
  const drag = useBuild((s) => s.drag);
  const design = useBuild((s) => s.history?.present ?? null);
  if (drag === null || drag.tile === null || design === null) return null;
  const at = nearestFree(design, drag.tile);
  if (at === null) return null;
  const cell = theme.grid.cellSize;
  const p = toWorld({ u: at.u * cell, v: at.v * cell });
  const style = kindStyle(drag.kind);
  const units = instanceUnits(drag.kind, 1);
  const [w, h, dd] = units.size;
  return (
    <group position={[p.x, 0, p.z]}>
      <RoundedBox
        args={[w, h, dd]}
        radius={theme.layout.cornerRadius}
        position={[0, h / 2, 0]}
        raycast={() => null}
      >
        <meshStandardMaterial
          color={style.color}
          transparent
          opacity={theme.build.ghostOpacity}
          depthWrite={false}
        />
      </RoundedBox>
      <SelectionRing radius={Math.hypot(w, dd) / 2} />
    </group>
  );
}

/** An invisible strip along each segment of a cable: a click selects the cable. */
function CableHit({
  cable,
}: {
  readonly cable: SceneLayout["cables"][number];
}) {
  const width = theme.build.cableHitWidth;
  return (
    <group
      onClick={(e) => {
        if (!stop(e)) return;
        select({ kind: "cable", from: cable.from, to: cable.to });
      }}
      onPointerOver={(e) => e.stopPropagation()}
    >
      {cable.points.slice(1).map((b, i) => {
        const a = cable.points[i]!;
        const length = Math.hypot(b.x - a.x, b.z - a.z);
        if (length < 1e-6) return null;
        return (
          <mesh
            key={i}
            position={[(a.x + b.x) / 2, a.y + 0.02, (a.z + b.z) / 2]}
            rotation={[0, -Math.atan2(b.z - a.z, b.x - a.x), 0]}
          >
            <boxGeometry args={[length, 0.1, width]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        );
      })}
    </group>
  );
}
