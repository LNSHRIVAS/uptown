// The data center for the loaded scenario, in an orthographic isometric
// view: a soft floor with a subtle grid along the cables, a block per node
// and a cable per edge, animated from the blended snapshot (scene/live.ts):
// heat, queues, traffic and errors. Pan and zoom only (no rotation),
// clamped to the floor. The layout comes from scene/layout.ts, every look
// from scene/theme.ts and every mapping from scene/visuals.ts.
import { Grid, Line, MapControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { useUi } from "../store";
import {
  clampTarget,
  fitView,
  ISO_DIRECTION,
  toWorld,
  layoutScene,
  type Cable,
  type SceneLayout,
} from "./layout";
import { NodeBlock } from "./NodeBlock";
import { useLive } from "./live";
import { LabelTracker, NodeLabels, type LabelRegistry } from "./NodeLabels";
import { theme } from "./theme";
import { Traffic } from "./Traffic";

export function DataCenterView() {
  const scenarioId = useUi((s) => s.frame?.scenario.id ?? null);
  // The wiring is fixed per scenario: lay it out again only on a new one.
  const [current, setCurrent] = useState<{
    readonly id: string;
    readonly layout: SceneLayout;
  } | null>(null);
  if (scenarioId !== (current?.id ?? null)) {
    const map = useUi.getState().frame?.scenario.map;
    setCurrent(
      scenarioId === null || map === undefined
        ? null
        : { id: scenarioId, layout: layoutScene(map) },
    );
  }
  const labels: LabelRegistry = useRef(new Map());
  const pointing = useUi((s) => s.hovered !== null);
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        cursor: pointing ? "pointer" : undefined,
      }}
    >
      <Canvas orthographic shadows flat dpr={[1, 2]}>
        <color attach="background" args={[theme.colors.background]} />
        {/* A new scenario remounts the floor, so its fit starts fresh. */}
        {current !== null && (
          <DataCenter key={current.id} layout={current.layout} />
        )}
        {current !== null && (
          <LabelTracker layout={current.layout} labels={labels} />
        )}
      </Canvas>
      {current !== null && (
        <NodeLabels key={current.id} layout={current.layout} labels={labels} />
      )}
    </div>
  );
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
          theme.colors.ground,
          theme.lighting.ambient,
        ]}
      />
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
      {/* The floor and its grid lie along the plan (turned 45° on the
          world), so the cables run along the grid lines. */}
      <group position={[centre.x, 0, centre.z]} rotation={[0, Math.PI / 4, 0]}>
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          receiveShadow
          onPointerOver={() => useUi.getState().setHovered(null)}
          onClick={(e) => {
            // A click on the bare floor (not a pan) closes the panel.
            if (e.delta <= theme.selection.clickSlopPx)
              useUi.getState().setSelected(null);
          }}
        >
          <planeGeometry args={[floor.width, floor.depth]} />
          <meshStandardMaterial color={theme.colors.ground} roughness={1} />
        </mesh>
        <Grid
          args={[floor.width, floor.depth]}
          position={[0, 0.004, 0]}
          cellSize={theme.grid.cellSize}
          sectionSize={theme.grid.cellSize}
          cellThickness={theme.grid.cellThickness}
          sectionThickness={theme.grid.cellThickness}
          cellColor={theme.colors.gridCell}
          sectionColor={theme.colors.gridCell}
          fadeDistance={1e4}
          fadeStrength={0}
        />
      </group>
      {layout.cables.map((cable, i) => (
        <CableLine key={i} cable={cable} />
      ))}
      <Traffic layout={layout} live={live} />
      {layout.nodes.map((node) => (
        <NodeBlock key={node.id} node={node} live={live} />
      ))}
    </>
  );
}

function CableLine({ cable }: { readonly cable: Cable }) {
  return (
    <Line
      points={cable.points.map((p) => [p.x, p.y, p.z] as const)}
      color={cable.async ? theme.colors.cableAsync : theme.colors.cableSync}
      lineWidth={cable.async ? theme.cable.widthAsync : theme.cable.widthSync}
      dashed={cable.async}
      dashSize={theme.cable.dashSize}
      gapSize={theme.cable.gapSize}
    />
  );
}

/**
 * Points the orthographic camera along the isometric direction at the
 * nodes, zoomed to fit them, and keeps panning over them.
 */
function CameraRig({ layout }: { readonly layout: SceneLayout }) {
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const controls = useRef<ComponentRef<typeof MapControls>>(null);
  const fitted = useRef(false);

  const fittedSize = useRef<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    const last = fittedSize.current;
    fittedSize.current = { width: size.width, height: size.height };
    if (fitted.current) {
      // The canvas changed size (a panel docked beside it, a window
      // resize): scale the zoom with it, so the same part of the floor
      // stays in view around the same centre.
      if (last === null) return;
      const k = Math.min(size.width / last.width, size.height / last.height);
      if (k === 1) return;
      const camera = get().camera;
      camera.zoom = Math.min(
        theme.camera.maxZoom,
        Math.max(theme.camera.minZoom, camera.zoom * k),
      );
      camera.updateProjectionMatrix();
      return;
    }
    // Fit once per scenario, when the canvas first has a size.
    fitted.current = true;
    const camera = get().camera;
    const { target: c, zoom } = fitView(layout.nodes, size);
    const d = theme.camera.distance;
    camera.position.set(
      c.x + ISO_DIRECTION.x * d,
      ISO_DIRECTION.y * d,
      c.z + ISO_DIRECTION.z * d,
    );
    camera.near = 0.1;
    camera.far = d * 4;
    camera.zoom = zoom;
    camera.lookAt(c.x, 0, c.z);
    camera.updateProjectionMatrix();
    controls.current?.target.set(c.x, 0, c.z);
    controls.current?.update();
  }, [get, size, layout]);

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
