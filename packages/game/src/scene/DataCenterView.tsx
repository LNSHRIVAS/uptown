// The data center for the loaded scenario, in an orthographic isometric
// view: a soft floor with a subtle grid, a block per node and a cable per
// edge. Pan and zoom only (no rotation), clamped to the floor. The layout
// comes from scene/layout.ts; every look comes from scene/theme.ts.
import { Grid, Line, MapControls } from "@react-three/drei";
import { Canvas, useThree } from "@react-three/fiber";
import { useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { useUi } from "../store";
import {
  boundsCentre,
  clampTarget,
  fitZoom,
  ISO_DIRECTION,
  layoutScene,
  type Cable,
  type SceneLayout,
} from "./layout";
import { NodeBlock } from "./NodeBlock";
import { theme } from "./theme";

export function DataCenterView() {
  const scenarioId = useUi((s) => s.frame?.scenario.id ?? null);
  return (
    <Canvas orthographic shadows flat dpr={[1, 2]}>
      <color attach="background" args={[theme.colors.background]} />
      {/* A new scenario remounts the floor, so its layout and fit start fresh. */}
      {scenarioId !== null && <DataCenter key={scenarioId} />}
    </Canvas>
  );
}

function DataCenter() {
  // The wiring is fixed per scenario; this component remounts on a new one.
  const [layout] = useState<SceneLayout>(() =>
    layoutScene(useUi.getState().frame!.scenario.map),
  );
  const { ground } = layout;
  const centre = boundsCentre(ground);
  const width = ground.maxX - ground.minX;
  const depth = ground.maxZ - ground.minZ;
  const [sx, sy, sz] = theme.lighting.sunOffset;
  const half = Math.max(width, depth) / 2 + 2;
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
        position={[centre.x + sx, sy, centre.z + sz]}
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
        <object3D attach="target" position={[centre.x, 0, centre.z]} />
      </directionalLight>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[centre.x, 0, centre.z]}
        receiveShadow
      >
        <planeGeometry args={[width, depth]} />
        <meshStandardMaterial color={theme.colors.ground} roughness={1} />
      </mesh>
      <Grid
        args={[width, depth]}
        position={[centre.x, 0.004, centre.z]}
        cellSize={theme.grid.cellSize}
        sectionSize={theme.grid.sectionSize}
        cellThickness={theme.grid.cellThickness}
        sectionThickness={theme.grid.sectionThickness}
        cellColor={theme.colors.gridCell}
        sectionColor={theme.colors.gridSection}
        fadeDistance={1e4}
        fadeStrength={0}
      />
      {layout.cables.map((cable, i) => (
        <CableLine key={i} cable={cable} />
      ))}
      {layout.nodes.map((node) => (
        <NodeBlock key={node.id} node={node} />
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
 * floor's centre, zoomed to fit it, and keeps panning over the floor.
 */
function CameraRig({ layout }: { readonly layout: SceneLayout }) {
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const controls = useRef<ComponentRef<typeof MapControls>>(null);
  const fitted = useRef(false);

  useLayoutEffect(() => {
    // Fit once per scenario, when the canvas first has a size.
    if (fitted.current || size.width === 0 || size.height === 0) return;
    fitted.current = true;
    const camera = get().camera;
    const c = boundsCentre(layout.ground);
    const d = theme.camera.distance;
    camera.position.set(
      c.x + ISO_DIRECTION.x * d,
      ISO_DIRECTION.y * d,
      c.z + ISO_DIRECTION.z * d,
    );
    camera.near = 0.1;
    camera.far = d * 4;
    camera.zoom = fitZoom(layout.ground, size);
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
