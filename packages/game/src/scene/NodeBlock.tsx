// One node of the data center: its instances as units of its component's
// silhouette, greyed out while it is down (its label, badge and "off" sign
// are in NodeLabels.tsx), and what its metrics look like: the glow under it
// and its window light (utilization), a pulsing roof light when
// overloaded, the line of figures waiting in its queue (or a broker's
// parcels on shelves) and red puffs for its errors. Every look comes from
// scene/visuals.ts; this file only applies it.
import { RoundedBox } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  Color,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
} from "three";
import { useUi } from "../store";
import { clickPiece, useBuild } from "../ui/builder/buildStore";
import {
  facingCamera,
  instanceUnits,
  toWorld,
  type PlacedNode,
} from "./layout";
import type { LiveRef } from "./live";
import { softDisc } from "./textures";
import { kindStyle, theme, type KindStyle } from "./theme";
import {
  crowdCount,
  crowdSlot,
  nodeLook,
  puffCount,
  puffs,
  shelfCount,
  shelfSlot,
  slotScale,
} from "./visuals";

/** Halos turn to face the camera. */
const FACING = facingCamera();

export function NodeBlock({
  node,
  live,
}: {
  readonly node: PlacedNode;
  readonly live: LiveRef;
}) {
  const instances = useUi(
    (s) => s.frame?.nodes.find((n) => n.id === node.id)?.instances ?? 1,
  );
  const offline = useUi(
    (s) => s.frame?.nodes.find((n) => n.id === node.id)?.offline ?? false,
  );
  const setHovered = useUi((s) => s.setHovered);
  const setSelected = useUi((s) => s.setSelected);
  const selected = useUi((s) => s.selected === node.id);
  const style = kindStyle(node.kind);
  const units = instanceUnits(node.kind, instances);
  const { body, accent } = useFadingMaterials(style, offline, units.ghost);
  const broker = node.kind === "queue";

  // Utilization → window light (the accents glow).
  useFrame(() => {
    const look = nodeLook(live.current.nodes.get(node.id), live.current.timeMs);
    const c = look.windowColor;
    const k = look.windowIntensity;
    accent.emissive.setRGB(c.r * k, c.g * k, c.b * k);
  });

  const hover = {
    onPointerOver: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      setHovered(node.id);
    },
    onPointerOut: () => {
      if (useUi.getState().hovered === node.id) setHovered(null);
    },
    // A click (not the end of a pan) opens the node's engineer panel,
    // or while building selects it (or connects the selected piece to it).
    onClick: (e: ThreeEvent<MouseEvent>) => {
      e.stopPropagation();
      if (e.delta > theme.selection.clickSlopPx) return;
      if (useBuild.getState().active) clickPiece(node.id);
      else setSelected(node.id);
    },
  };

  return (
    <group position={[node.x, 0, node.z]} {...hover}>
      <Glow node={node} live={live} radius={glowRadius(style)} />
      {selected && (
        <SelectionRing radius={Math.hypot(style.unit[0], style.unit[2]) / 2} />
      )}
      {units.offsets.map((o, i) => (
        <group key={i} position={[o.x, o.y, o.z]}>
          <Unit style={style} size={units.size} body={body} accent={accent} />
        </group>
      ))}
      <RoofLight node={node} live={live} top={units.top} />
      {broker ? (
        <Shelves node={node} live={live} />
      ) : (
        <Crowd node={node} live={live} />
      )}
      <Puffs node={node} live={live} top={units.top} />
    </group>
  );
}

const glowRadius = (style: KindStyle) =>
  Math.hypot(style.unit[0], style.unit[2]) / 2 + theme.heat.glowRadius;

/** The glow on the floor under the block: its heat. */
function Glow({
  node,
  live,
  radius,
}: {
  readonly node: PlacedNode;
  readonly live: LiveRef;
  readonly radius: number;
}) {
  const material = useRef<MeshBasicMaterial>(null);
  useFrame(() => {
    const m = material.current;
    if (m === null) return;
    const look = nodeLook(live.current.nodes.get(node.id), live.current.timeMs);
    const c = look.glowColor;
    m.color.setRGB(c.r, c.g, c.b);
    m.opacity = look.glowOpacity;
  });
  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, 0.012, 0]}
      renderOrder={-1}
      raycast={() => null}
    >
      <circleGeometry args={[radius, 40]} />
      <meshBasicMaterial
        ref={material}
        map={softDisc()}
        transparent
        depthWrite={false}
        opacity={0}
      />
    </mesh>
  );
}

/** A ring on the floor round the node whose engineer panel is open. */
export function SelectionRing({ radius }: { readonly radius: number }) {
  const r = radius + theme.selection.gap;
  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, 0.016, 0]}
      raycast={() => null}
    >
      <ringGeometry args={[r, r + theme.selection.width, 64]} />
      <meshBasicMaterial
        color={theme.selection.color}
        transparent
        opacity={theme.selection.opacity}
        depthWrite={false}
      />
    </mesh>
  );
}

/** A red light on the roof that pulses while the node is overloaded. */
function RoofLight({
  node,
  live,
  top,
}: {
  readonly node: PlacedNode;
  readonly live: LiveRef;
  readonly top: number;
}) {
  const bulb = useRef<Mesh>(null);
  const halo = useRef<Mesh>(null);
  const bulbMaterial = useRef<MeshBasicMaterial>(null);
  const haloMaterial = useRef<MeshBasicMaterial>(null);
  useFrame(() => {
    const l = live.current;
    const light = nodeLook(l.nodes.get(node.id), l.timeMs).roofLight;
    for (const m of [bulb.current, halo.current]) {
      if (m !== null) m.visible = light > 0;
    }
    halo.current?.scale.setScalar(0.6 + light);
    if (haloMaterial.current !== null)
      haloMaterial.current.opacity = 0.85 * light;
    bulbMaterial.current?.color
      .set(theme.heat.roofColor)
      .multiplyScalar(0.55 + 0.45 * light);
  });
  const r = theme.heat.roofRadius;
  return (
    <group position={[0, top + r + 0.12, 0]}>
      <mesh ref={bulb} visible={false}>
        <sphereGeometry args={[r, 16, 12]} />
        <meshBasicMaterial ref={bulbMaterial} color={theme.heat.roofColor} />
      </mesh>
      {/* A disc facing the isometric camera: the light's halo. */}
      <mesh
        ref={halo}
        visible={false}
        rotation={[FACING.x, FACING.y, 0, "YXZ"]}
        raycast={() => null}
      >
        <circleGeometry args={[r * 4, 32]} />
        <meshBasicMaterial
          ref={haloMaterial}
          color={theme.heat.roofColor}
          map={softDisc()}
          transparent
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

const scratch = new Object3D();

/** The queue: a line of small figures standing in front of the block. */
function Crowd({
  node,
  live,
}: {
  readonly node: PlacedNode;
  readonly live: LiveRef;
}) {
  const c = theme.crowd;
  const bodies = useRef<InstancedMesh>(null);
  const heads = useRef<InstancedMesh>(null);
  const slots = useMemo(
    () =>
      Array.from({ length: c.max }, (_, i) => {
        const p = crowdSlot(i);
        return toWorld(p);
      }),
    [c.max],
  );
  useLayoutEffect(() => {
    const mesh = bodies.current;
    if (mesh === null) return;
    const color = new Color();
    for (let i = 0; i < c.max; i++) {
      mesh.setColorAt(i, color.set(c.colors[i % c.colors.length]!));
    }
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
  }, [c.max, c.colors]);
  useFrame(() => {
    const m = live.current.nodes.get(node.id);
    const count = m === undefined ? 0 : crowdCount(m.queueDepth);
    for (const [mesh, y] of [
      [bodies.current, c.height / 2],
      [heads.current, c.height + c.head * 0.6],
    ] as const) {
      if (mesh === null) continue;
      for (let i = 0; i < c.max; i++) {
        const s = slotScale(count, i);
        const p = slots[i]!;
        // A figure grows up out of the floor as it joins.
        scratch.position.set(p.x, y * s, p.z);
        scratch.scale.setScalar(s);
        scratch.updateMatrix();
        mesh.setMatrixAt(i, scratch.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  });
  return (
    <>
      <instancedMesh
        ref={bodies}
        args={[undefined, undefined, c.max]}
        castShadow
        frustumCulled={false}
      >
        <capsuleGeometry args={[c.radius, c.height - 2 * c.radius, 4, 8]} />
        <meshStandardMaterial roughness={0.8} />
      </instancedMesh>
      <instancedMesh
        ref={heads}
        args={[undefined, undefined, c.max]}
        castShadow
        frustumCulled={false}
      >
        <sphereGeometry args={[c.head, 12, 8]} />
        <meshStandardMaterial color="#f2d4b5" roughness={0.8} />
      </instancedMesh>
    </>
  );
}

/** A broker's backlog: parcels piling up on shelves beside it. */
function Shelves({
  node,
  live,
}: {
  readonly node: PlacedNode;
  readonly live: LiveRef;
}) {
  const s = theme.shelves;
  const max = s.rows * s.perRow;
  const parcels = useRef<InstancedMesh>(null);
  useFrame(() => {
    const mesh = parcels.current;
    if (mesh === null) return;
    const m = live.current.nodes.get(node.id);
    const count = m === undefined ? 0 : shelfCount(m.queueDepth);
    for (let i = 0; i < max; i++) {
      const k = slotScale(count, i);
      const p = shelfSlot(i);
      scratch.position.set(p.u, p.y - (s.parcelSize / 2) * (1 - k), 0);
      scratch.scale.setScalar(k);
      scratch.updateMatrix();
      mesh.setMatrixAt(i, scratch.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });
  const at = toWorld({ u: 0, v: s.offsetV });
  // The shelf runs along the plan's u, which is the world's x.
  return (
    <group position={[at.x, 0, at.z]}>
      {Array.from({ length: s.rows }, (_, r) => (
        <mesh
          key={r}
          position={[0, (r + 1) * s.rowHeight - s.rowHeight / 2 - 0.07, 0]}
          castShadow
          receiveShadow
        >
          <boxGeometry args={[s.width + 0.08, 0.03, s.depth]} />
          <meshStandardMaterial color={s.color} roughness={0.9} />
        </mesh>
      ))}
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[
            (side * (s.width + 0.08)) / 2,
            (s.rows * s.rowHeight) / 2,
            0,
          ]}
          castShadow
        >
          <boxGeometry args={[0.04, s.rows * s.rowHeight, s.depth]} />
          <meshStandardMaterial color={s.color} roughness={0.9} />
        </mesh>
      ))}
      <instancedMesh
        ref={parcels}
        args={[undefined, undefined, max]}
        castShadow
        frustumCulled={false}
      >
        <boxGeometry args={[s.parcelSize, s.parcelSize, s.parcelSize]} />
        <meshStandardMaterial color={s.parcelColor} roughness={0.7} />
      </instancedMesh>
    </group>
  );
}

/** Errors: red puffs rising off the top of the node. */
function Puffs({
  node,
  live,
  top,
}: {
  readonly node: PlacedNode;
  readonly live: LiveRef;
  readonly top: number;
}) {
  const p = theme.puffs;
  const mesh = useRef<InstancedMesh>(null);
  useFrame(() => {
    const m = mesh.current;
    if (m === null) return;
    const metrics = live.current.nodes.get(node.id);
    const count = metrics === undefined ? 0 : puffCount(metrics.errorRate);
    const shown = puffs(count, live.current.timeMs);
    for (let i = 0; i < p.max; i++) {
      const puff = shown[i];
      if (puff === undefined) {
        scratch.scale.setScalar(0);
      } else {
        scratch.position.set(puff.x, top + 0.1 + puff.y, puff.z);
        scratch.scale.setScalar(puff.scale);
      }
      scratch.updateMatrix();
      m.setMatrixAt(i, scratch.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh
      ref={mesh}
      args={[undefined, undefined, p.max]}
      frustumCulled={false}
      raycast={() => null}
    >
      <icosahedronGeometry args={[p.size, 1]} />
      <meshBasicMaterial
        color={p.color}
        transparent
        opacity={p.opacity}
        depthWrite={false}
      />
    </instancedMesh>
  );
}

/**
 * The node's two materials, easing to grey while it is down and back to its
 * colours when it comes up, over the theme's downFadeMs.
 */
function useFadingMaterials(
  style: KindStyle,
  offline: boolean,
  ghost: boolean,
) {
  const materials = useMemo(
    () => ({
      body: new MeshStandardMaterial({ color: style.color, roughness: 0.7 }),
      accent: new MeshStandardMaterial({ color: style.accent, roughness: 0.5 }),
    }),
    [style],
  );
  const target = useMemo(
    () => ({
      body: new Color(offline ? theme.colors.down : style.color),
      accent: new Color(offline ? theme.colors.downAccent : style.accent),
    }),
    [offline, style],
  );
  useLayoutEffect(() => {
    for (const m of [materials.body, materials.accent]) {
      m.transparent = ghost;
      m.opacity = ghost ? theme.ghostOpacity : 1;
      m.depthWrite = !ghost;
      m.needsUpdate = true;
    }
  }, [materials, ghost]);
  useFrame((_, dt) => {
    // 99% of the way in downFadeMs: e^(−4.6) ≈ 0.01.
    const k = 1 - Math.exp((-dt * 1000 * 4.6) / theme.timings.downFadeMs);
    materials.body.color.lerp(target.body, k);
    materials.accent.color.lerp(target.accent, k);
  });
  return materials;
}

interface UnitProps {
  readonly style: KindStyle;
  readonly size: readonly [number, number, number];
  readonly body: MeshStandardMaterial;
  readonly accent: MeshStandardMaterial;
}

/** One instance, centred on its own middle, in its kind's silhouette. */
function Unit({ style, size, body, accent }: UnitProps) {
  const [w, h, d] = size;
  const r = Math.min(theme.layout.cornerRadius, w / 4, h / 4, d / 4);
  switch (style.silhouette) {
    case "rack":
      return (
        <>
          <RoundedBox
            args={[w, h, d]}
            radius={r}
            material={body}
            castShadow
            receiveShadow
          />
          {[0.28, 0.08, -0.12].map((f) => (
            <mesh
              key={f}
              position={[w / 2 + 0.005, f * h, 0]}
              material={accent}
            >
              <boxGeometry args={[0.02, h * 0.07, d * 0.7]} />
            </mesh>
          ))}
        </>
      );
    case "router":
      return (
        <>
          <RoundedBox
            args={[w, h, d]}
            radius={r}
            material={body}
            castShadow
            receiveShadow
          />
          <mesh position={[0, h / 2 + 0.06, 0]} material={accent} castShadow>
            <cylinderGeometry args={[d * 0.28, d * 0.32, 0.12, 24]} />
          </mesh>
          {[-0.3, -0.1, 0.1, 0.3].map((f) => (
            <mesh
              key={f}
              position={[w / 2 + 0.005, 0, f * d]}
              material={accent}
            >
              <boxGeometry args={[0.02, h * 0.3, 0.06]} />
            </mesh>
          ))}
        </>
      );
    case "puck":
      return (
        <>
          <mesh material={body} castShadow receiveShadow>
            <cylinderGeometry args={[w / 2, w / 2, h, 6]} />
          </mesh>
          <mesh material={accent}>
            <cylinderGeometry args={[w / 2 + 0.02, w / 2 + 0.02, h * 0.2, 6]} />
          </mesh>
        </>
      );
    case "drum":
      return (
        <>
          <mesh material={body} castShadow receiveShadow>
            <cylinderGeometry args={[w / 2, w / 2, h, 32]} />
          </mesh>
          <mesh position={[0, h / 2 - h * 0.12, 0]} material={accent}>
            <cylinderGeometry
              args={[w / 2 + 0.015, w / 2 + 0.015, h * 0.1, 32]}
            />
          </mesh>
        </>
      );
    case "dome": {
      const plinth = h * 0.3;
      return (
        <>
          <RoundedBox
            args={[w, plinth, d]}
            radius={Math.min(r, plinth / 3)}
            position={[0, -h / 2 + plinth / 2, 0]}
            material={accent}
            castShadow
            receiveShadow
          />
          <mesh
            position={[0, -h / 2 + plinth, 0]}
            material={body}
            castShadow
            receiveShadow
          >
            <sphereGeometry
              args={[
                Math.min(w, d) * 0.45,
                32,
                16,
                0,
                Math.PI * 2,
                0,
                Math.PI / 2,
              ]}
            />
          </mesh>
        </>
      );
    }
    case "conveyor": {
      const belt = h * 0.55;
      return (
        <>
          <RoundedBox
            args={[w, belt, d]}
            radius={Math.min(r, belt / 3)}
            position={[0, -h / 2 + belt / 2, 0]}
            material={body}
            castShadow
            receiveShadow
          />
          {[-0.3, 0, 0.3].map((f) => (
            <mesh
              key={f}
              position={[f * w, -h / 2 + belt + (h - belt) / 2, 0]}
              material={accent}
              castShadow
            >
              <boxGeometry args={[w * 0.18, h - belt, d * 0.5]} />
            </mesh>
          ))}
        </>
      );
    }
  }
}
