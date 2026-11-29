// The data center for the loaded scenario, in an orthographic isometric
// view: a room inside the town's building (a floor with a subtle grid
// along the cables, low walls along the back and sides, warm lamps; the
// town shows round it through the transparent canvas), a block per node
// and a cable per edge, animated from the blended snapshot (scene/live.ts):
// heat, queues, traffic and errors. Pan and zoom only (no rotation),
// clamped to the floor. The view fits the nodes to the part of the window
// the floating panels leave free, and fits again when a panel opens or
// closes. The layout comes from scene/layout.ts, every look
// from scene/theme.ts and every mapping from scene/visuals.ts.
import { Line, MapControls } from "@react-three/drei";
import {
  Color,
  Matrix4,
  Plane,
  Raycaster,
  Vector2,
  Vector3,
  type InstancedMesh,
} from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import { useUi } from "../store";
import { select, useBuild } from "../ui/builder/buildStore";
import { buildRoom, designMap } from "../ui/builder/edits";
import type { Design } from "../worker-api";
import { DESIGN_SCENARIO_ID } from "../worker-api";
import { BuildFloor, DoorPiece } from "./BuildFloor";
import { setFloorProbe, setFloorProjector } from "./pointer";
import {
  clampTarget,
  floorTiles,
  fitView,
  insetsFrom,
  ISO_DIRECTION,
  NO_INSETS,
  toPlan,
  toWorld,
  layoutScene,
  type Cable,
  type Floor,
  type Insets,
  type SceneLayout,
} from "./layout";
import { NodeBlock } from "./NodeBlock";
import { useLive } from "./live";
import { LabelTracker, NodeLabels, type LabelRegistry } from "./NodeLabels";
import { theme } from "./theme";
import { Traffic } from "./Traffic";

export function DataCenterView() {
  const scenarioId = useUi((s) => s.frame?.scenario.id ?? null);
  const design = useBuild((s) => s.history?.present ?? null);
  const catalog = useBuild((s) => s.catalog);
  // A design on the floor is drawn from the build store (the player's
  // placement, with the door); a scenario from its fixed wiring.
  const showDesign = scenarioId === DESIGN_SCENARIO_ID && design !== null;
  const source = showDesign ? design : scenarioId;
  // Lay it out again only when the wiring changes: a new scenario, an edit.
  const [current, setCurrent] = useState<{
    readonly source: unknown;
    readonly key: string;
    readonly layout: SceneLayout;
  } | null>(null);
  if (source !== (current?.source ?? null)) {
    const map = useUi.getState().frame?.scenario.map;
    setCurrent(
      showDesign
        ? {
            source,
            key: DESIGN_SCENARIO_ID,
            layout: layoutScene(
              designMap(
                design,
                theme.layout.cell,
                Object.fromEntries(
                  (catalog?.cards ?? []).map((c) => [c.component, c.name]),
                ),
                catalog?.service?.door ?? "The door",
              ),
              theme,
              { floor: buildFloor(design) },
            ),
          }
        : scenarioId === null || map === undefined
          ? null
          : { source, key: scenarioId, layout: layoutScene(map) },
    );
  }
  const labels: LabelRegistry = useRef(new Map());
  const pointing = useUi((s) => s.hovered !== null);
  const building = useBuild((s) => s.active);
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        cursor: pointing ? "pointer" : undefined,
      }}
      data-building={building}
    >
      {/* Transparent round the room: the town shows through. */}
      <Canvas orthographic shadows flat dpr={[1, 2]} gl={{ alpha: true }}>
        <PointerProbe />
        {/* A new scenario remounts the floor, so its fit starts fresh. */}
        {current !== null && (
          <DataCenter key={current.key} layout={current.layout} />
        )}
        {current !== null && (
          <LabelTracker layout={current.layout} labels={labels} />
        )}
      </Canvas>
      {current !== null && (
        <NodeLabels key={current.key} layout={current.layout} labels={labels} />
      )}
    </div>
  );
}

/** The build room's floor on the plan: sized to the design (buildRoom, in tiles). */
function buildFloor(design: Design): Floor {
  const cell = theme.grid.cellSize;
  const room = buildRoom(design);
  return {
    centre: {
      u: ((room.minU + room.maxU) / 2) * cell,
      v: ((room.minV + room.maxV) / 2) * cell,
    },
    width: (room.maxU - room.minU) * cell,
    depth: (room.maxV - room.minV) * cell,
  };
}

/**
 * Registers the floor probe (scene/pointer.ts): a screen point to the
 * point on the floor under it, by a ray from the camera.
 */
function PointerProbe() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const ray = new Raycaster();
    const ground = new Plane(new Vector3(0, 1, 0), 0);
    const hit = new Vector3();
    const ndc = new Vector2();
    setFloorProbe((cx, cy) => {
      const { camera, gl } = get();
      const r = gl.domElement.getBoundingClientRect();
      if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom)
        return null;
      ndc.set(
        ((cx - r.left) / r.width) * 2 - 1,
        -((cy - r.top) / r.height) * 2 + 1,
      );
      ray.setFromCamera(ndc, camera);
      if (ray.ray.intersectPlane(ground, hit) === null) return null;
      return toPlan(hit);
    });
    const at = new Vector3();
    setFloorProjector((u, v, y) => {
      const { camera, gl } = get();
      const r = gl.domElement.getBoundingClientRect();
      const w = toWorld({ u, v }, y);
      at.set(w.x, w.y, w.z).project(camera);
      return {
        x: r.left + ((at.x + 1) / 2) * r.width,
        y: r.top + ((1 - at.y) / 2) * r.height,
      };
    });
    return () => {
      setFloorProbe(null);
      setFloorProjector(null);
    };
  }, [get]);
  return null;
}

function DataCenter({ layout }: { readonly layout: SceneLayout }) {
  const live = useLive();
  const { floor } = layout;
  const centre = toWorld(floor.centre);
  const { bounds } = layout;
  const nodesCentre = toWorld({
    u: (bounds.minU + bounds.maxU) / 2,
    v: (bounds.minV + bounds.maxV) / 2,
  });
  const [sx, sy, sz] = theme.lighting.sunOffset;
  // The shadow camera covers the nodes, not the whole floor.
  const half =
    Math.max(bounds.maxU - bounds.minU, bounds.maxV - bounds.minV) / 2 + 4;
  return (
    <>
      <CameraRig layout={layout} />
      <hemisphereLight
        args={[
          theme.colors.skylight,
          theme.room.bounce,
          theme.lighting.ambient,
        ]}
      />
      <Lamps layout={layout} />
      <directionalLight
        position={[nodesCentre.x + sx, sy, nodesCentre.z + sz]}
        intensity={theme.lighting.sun}
        color={theme.colors.sunlight}
        castShadow
        shadow-mapSize={[
          theme.lighting.shadowMapSize,
          theme.lighting.shadowMapSize,
        ]}
        shadow-camera-left={-half}
        shadow-camera-right={half}
        shadow-camera-top={half}
        shadow-camera-bottom={-half}
        shadow-camera-far={80}
        shadow-bias={-0.0005}
      >
        <object3D
          attach="target"
          position={[nodesCentre.x, 0, nodesCentre.z]}
        />
      </directionalLight>
      {/* The floor lies along the plan, which lies along the world. */}
      <group position={[centre.x, 0, centre.z]}>
        <Room width={floor.width} depth={floor.depth} />
        <Tiles width={floor.width} depth={floor.depth} />
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          receiveShadow
          onPointerOver={() => useUi.getState().setHovered(null)}
          onClick={(e) => {
            // A click on the bare floor (not a pan) closes the panel, or
            // drops the build selection.
            if (e.delta > theme.selection.clickSlopPx) return;
            if (useBuild.getState().active) select(null);
            else useUi.getState().setSelected(null);
          }}
        >
          <planeGeometry args={[floor.width, floor.depth]} />
          <meshStandardMaterial color={theme.room.grout} roughness={1} />
        </mesh>
      </group>
      {layout.cables.map((cable, i) => (
        <CableLine key={i} cable={cable} />
      ))}
      <Traffic layout={layout} live={live} />
      {layout.nodes.map((node) =>
        node.kind === "door" ? (
          <DoorPiece key={node.id} node={node} />
        ) : (
          <NodeBlock key={node.id} node={node} live={live} />
        ),
      )}
      <BuildFloor layout={layout} />
    </>
  );
}

/**
 * The room round the floor, in the floor's frame (x along the plan's u,
 * z along v; the camera looks from +x +z): a plinth under the floor and
 * low walls along the two back sides (−u and −v), with a cream top and a
 * terracotta skirting. The two front sides are open, a cut-away, like
 * the town's diorama.
 */
function Room({
  width,
  depth,
}: {
  readonly width: number;
  readonly depth: number;
}) {
  const r = theme.room;
  const t = r.wallThickness;
  const h = r.wallHeight;
  const walls: { at: [number, number]; size: [number, number] }[] = [
    // Back right on screen: along u, behind the first row.
    { at: [-t / 2, -depth / 2 - t / 2], size: [width + t, t] },
    // Back left: along v, behind the first column.
    { at: [-width / 2 - t / 2, 0], size: [t, depth] },
  ];
  return (
    <>
      <mesh position={[-t / 2, -r.plinth / 2 - 0.002, -t / 2]} receiveShadow>
        <boxGeometry args={[width + t, r.plinth, depth + t]} />
        <meshStandardMaterial color={r.plinthColor} roughness={1} />
      </mesh>
      {walls.map((w, k) => (
        <group key={k} position={[w.at[0], 0, w.at[1]]}>
          <mesh position={[0, h / 2, 0]} castShadow receiveShadow>
            <boxGeometry args={[w.size[0], h, w.size[1]]} />
            <meshStandardMaterial color={r.wall} roughness={0.9} />
          </mesh>
          <mesh position={[0, h + 0.02, 0]}>
            <boxGeometry args={[w.size[0] + 0.02, 0.04, w.size[1] + 0.04]} />
            <meshStandardMaterial color={r.wallTop} roughness={0.8} />
          </mesh>
          <mesh position={[0, 0.05, 0]}>
            <boxGeometry args={[w.size[0] + 0.01, 0.1, w.size[1] + 0.02]} />
            <meshStandardMaterial color={r.skirting} roughness={0.8} />
          </mesh>
        </group>
      ))}
    </>
  );
}

/**
 * The floor's tiles, one instanced box per cell over the grout, in a warm
 * checker (floorTiles in layout.ts). They take no pointer events: the
 * plane under them does.
 */
function Tiles({
  width,
  depth,
}: {
  readonly width: number;
  readonly depth: number;
}) {
  const tiles = useMemo(() => floorTiles(width, depth), [width, depth]);
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (mesh === null) return;
    const m = new Matrix4();
    const c = new Color();
    tiles.forEach((tile, i) => {
      m.makeTranslation(tile.x, theme.room.tileThickness / 2, tile.z);
      mesh.setMatrixAt(i, m);
      c.set(tile.color);
      mesh.setColorAt(i, c);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
  }, [tiles]);
  const size = theme.grid.cellSize - theme.room.tileGap;
  return (
    <instancedMesh
      key={tiles.length}
      ref={ref}
      args={[undefined, undefined, tiles.length]}
      receiveShadow
      raycast={() => null}
    >
      <boxGeometry args={[size, theme.room.tileThickness, size]} />
      <meshStandardMaterial roughness={0.75} />
    </instancedMesh>
  );
}

/** Warm lamps over the floor, one per lampSpacing along each side. */
function Lamps({ layout }: { readonly layout: SceneLayout }) {
  const r = theme.room;
  const { floor } = layout;
  const nu = Math.max(1, Math.round(floor.width / r.lampSpacing));
  const nv = Math.max(1, Math.round(floor.depth / r.lampSpacing));
  const lamps: { u: number; v: number }[] = [];
  for (let a = 0; a < nu; a++)
    for (let b = 0; b < nv; b++)
      lamps.push({
        u: floor.centre.u - floor.width / 2 + (floor.width * (a + 0.5)) / nu,
        v: floor.centre.v - floor.depth / 2 + (floor.depth * (b + 0.5)) / nv,
      });
  return (
    <>
      {lamps.map((l, k) => {
        const p = toWorld(l, r.lampHeight);
        return (
          <pointLight
            key={k}
            position={[p.x, p.y, p.z]}
            color={r.lamp}
            intensity={r.lampIntensity / Math.sqrt(lamps.length)}
            distance={r.lampSpacing * 2.5}
            decay={0}
          />
        );
      })}
    </>
  );
}

function CableLine({ cable }: { readonly cable: Cable }) {
  const selected = useBuild(
    (s) =>
      s.selection?.kind === "cable" &&
      s.selection.from === cable.from &&
      s.selection.to === cable.to,
  );
  const width = cable.async ? theme.cable.widthAsync : theme.cable.widthSync;
  return (
    <Line
      points={cable.points.map((p) => [p.x, p.y, p.z] as const)}
      color={
        selected
          ? theme.build.selected
          : cable.async
            ? theme.colors.cableAsync
            : theme.colors.cableSync
      }
      lineWidth={selected ? width * 2 : width}
      dashed={cable.async}
      dashSize={theme.cable.dashSize}
      gapSize={theme.cable.gapSize}
    />
  );
}

/** The floating UI the fit keeps the nodes clear of. */
const COVERS = [
  ".panel[data-open='true']",
  ".build-drawer",
  ".engineer",
  ".hud",
  ".brand",
  ".back-to-town",
  ".panel-toggle",
];

/** What the floating UI covers along each edge of the canvas, measured now. */
function measureInsets(canvas: HTMLElement): Insets {
  const c = canvas.getBoundingClientRect();
  const rects = COVERS.flatMap((sel) =>
    [...document.querySelectorAll<HTMLElement>(sel)].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left - c.left,
        top: r.top - c.top,
        right: r.right - c.left,
        bottom: r.bottom - c.top,
      };
    }),
  );
  return insetsFrom({ width: c.width, height: c.height }, rects);
}

const sameInsets = (a: Insets, b: Insets) =>
  Math.abs(a.left - b.left) < 2 &&
  Math.abs(a.right - b.right) < 2 &&
  Math.abs(a.top - b.top) < 2 &&
  Math.abs(a.bottom - b.bottom) < 2;

/** How often the rig looks at the panels (ms), and how long a refit eases. */
const MEASURE_MS = 150;
const REFIT_MS = 320;

/**
 * Points the orthographic camera along the isometric direction at the
 * nodes, zoomed to fit them in the part of the canvas the floating panels
 * leave free, and keeps panning over them. When a panel opens or closes
 * (or the canvas resizes) it eases to the new fit.
 */
function CameraRig({ layout }: { readonly layout: SceneLayout }) {
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const controls = useRef<ComponentRef<typeof MapControls>>(null);
  const insets = useRef<Insets | null>(null);
  const lastMeasure = useRef(0);
  const anim = useRef<{
    from: { x: number; z: number; zoom: number };
    to: { x: number; z: number; zoom: number };
    start: number;
  } | null>(null);

  const place = (pose: { x: number; z: number; zoom: number }) => {
    const camera = get().camera;
    const d = theme.camera.distance;
    camera.position.set(
      pose.x + ISO_DIRECTION.x * d,
      ISO_DIRECTION.y * d,
      pose.z + ISO_DIRECTION.z * d,
    );
    camera.near = 0.1;
    camera.far = d * 4;
    camera.zoom = pose.zoom;
    camera.lookAt(pose.x, 0, pose.z);
    camera.updateProjectionMatrix();
    controls.current?.target.set(pose.x, 0, pose.z);
  };

  const fitTo = (inset: Insets, ease: boolean) => {
    const { target, zoom } = fitView(
      layout.nodes,
      size,
      theme,
      inset,
      layout.floor,
    );
    const to = { x: target.x, z: target.z, zoom };
    const camera = get().camera;
    const t = controls.current?.target;
    if (!ease || t === undefined || useUi.getState().reducedMotion) {
      anim.current = null;
      place(to);
      controls.current?.update();
      return;
    }
    anim.current = {
      from: { x: t.x, z: t.z, zoom: camera.zoom },
      to,
      start: performance.now(),
    };
  };

  // Fit when the canvas first has a size (once per scenario) and when it
  // resizes.
  useLayoutEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    const canvas = get().gl.domElement;
    const first = insets.current === null;
    insets.current = first ? measureInsets(canvas) : insets.current;
    fitTo(insets.current ?? NO_INSETS, !first);
    // fitTo reads only refs, the layout and the size
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [get, size, layout]);

  useFrame(() => {
    const now = performance.now();
    if (now - lastMeasure.current > MEASURE_MS && insets.current !== null) {
      lastMeasure.current = now;
      const next = measureInsets(get().gl.domElement);
      if (!sameInsets(next, insets.current)) {
        insets.current = next;
        fitTo(next, true);
      }
    }
    const a = anim.current;
    if (a === null) return;
    const raw = Math.min(1, (now - a.start) / REFIT_MS);
    const k = raw * raw * (3 - 2 * raw);
    // Zoom eases geometrically, so the motion feels even.
    place({
      x: a.from.x + (a.to.x - a.from.x) * k,
      z: a.from.z + (a.to.z - a.from.z) * k,
      zoom: a.from.zoom * Math.pow(a.to.zoom / a.from.zoom, k),
    });
    if (raw >= 1) {
      anim.current = null;
      controls.current?.update();
    }
  });

  const clamp = () => {
    const ctl = controls.current;
    if (ctl === null) return;
    const t = clampTarget(ctl.target, layout.bounds);
    const dx = t.x - ctl.target.x;
    const dz = t.z - ctl.target.z;
    if (dx === 0 && dz === 0) return;
    ctl.target.x += dx;
    ctl.target.z += dz;
    ctl.object.position.x += dx;
    ctl.object.position.z += dz;
  };

  return (
    <MapControls
      ref={controls}
      makeDefault
      enableRotate={false}
      enableDamping
      zoomToCursor
      minZoom={theme.camera.minZoom}
      maxZoom={theme.camera.maxZoom}
      onChange={clamp}
    />
  );
}
