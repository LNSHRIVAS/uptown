// The town view, the game's default: the bakery district as a miniature on
// a cream plinth, in soft afternoon light, with citizens walking to the
// bakery and the data center at the edge of town. Pan and zoom (no
// rotation); clicking the data center zooms the camera into it, its roof
// lifts away, and the data center view takes over (App.tsx). Everything
// moving is driven by the blended snapshot (scene/live.ts) through
// town/townVisuals.ts.
import { MapControls, RoundedBox } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from "react";
import {
  CanvasTexture,
  SRGBColorSpace,
  type Scene,
  PCFShadowMap,
  PCFSoftShadowMap,
  Vector3,
  type Camera,
  type OrthographicCamera,
} from "three";
import { useUi } from "../../store";
import { useLive } from "../live";
import { Citizens } from "./Citizens";
import { DataCenterBuilding } from "./DataCenterBuilding";
import { TiltShift } from "./TiltShift";
import { TownGround } from "./TownModels";
import { bakeryDistrict, tileCentre, type TownLayout } from "./townLayout";
import { townTheme } from "./townTheme";
import { easeInOut, poseAt, zoomProgress, type CameraPose } from "./transition";

const DIRECTION = new Vector3(...townTheme.camera.direction).normalize();

/** The town's DOM labels by id, shared by the DOM and the tracker. */
type Labels = RefObject<Map<string, HTMLDivElement>>;

export function TownView({ active }: { readonly active: boolean }) {
  const layout = useMemo(() => bakeryDistrict(), []);
  const quality = useUi((s) => s.quality);
  const labels: Labels = useRef(new Map());
  return (
    <div className="town" style={{ position: "absolute", inset: 0 }}>
      <Canvas
        orthographic
        flat
        shadows={{ type: quality === "low" ? PCFShadowMap : PCFSoftShadowMap }}
        dpr={quality === "low" ? 1 : [1, 2]}
        // Under the data center view: stop animating, but keep the last
        // frame (redrawn on a resize), the town seen round the room.
        frameloop={active ? "always" : "demand"}
        onPointerMissed={() => (document.body.style.cursor = "")}
      >
        <Suspense fallback={null}>
          <Town layout={layout} labels={labels} />
        </Suspense>
        {quality === "high" && <TiltShift />}
      </Canvas>
      <TownLabels labels={labels} />
    </div>
  );
}

function Town({
  layout,
  labels,
}: {
  readonly layout: TownLayout;
  readonly labels: Labels;
}) {
  const live = useLive();
  const quality = useUi((s) => s.quality);
  const l = townTheme.lighting;
  const [sx, sy, sz] = l.sunOffset;
  const half = Math.max(layout.width, layout.depth) / 2 + 1.5;
  const size = quality === "low" ? l.shadowMapSizeLow : l.shadowMapSize;
  const p = townTheme.plinth;
  return (
    <>
      <CameraRig layout={layout} />
      <Sky />
      <hemisphereLight args={[l.sky, l.ground, l.ambient]} />
      <directionalLight
        position={[sx, sy, sz]}
        intensity={l.sun}
        color={l.sunColor}
        castShadow
        shadow-mapSize={[size, size]}
        shadow-camera-left={-half}
        shadow-camera-right={half}
        shadow-camera-top={half}
        shadow-camera-bottom={-half}
        shadow-camera-near={0.5}
        shadow-camera-far={40}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-radius={quality === "low" ? 1 : 4}
      />
      {/* The cream plinth the district stands on. */}
      <RoundedBox
        args={[
          layout.width + p.margin * 2,
          p.depth,
          layout.depth + p.margin * 2,
        ]}
        radius={p.radius}
        // Its top just under the tiles' undersides.
        position={[0, -p.depth / 2 - 0.065, 0]}
        receiveShadow
      >
        <meshStandardMaterial color={p.color} roughness={1} />
      </RoundedBox>
      <TownGround layout={layout} />
      <DataCenterBuilding layout={layout} live={live} />
      <Citizens layout={layout} live={live} />
      <LabelTracker layout={layout} labels={labels} />
    </>
  );
}

/** A box on the ground, in world units, and how tall what stands in it is. */
interface GroundBox {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly bottom: number;
  readonly top: number;
}

/** The whole district, plinth included. */
function districtBox(layout: TownLayout): GroundBox {
  const hw = layout.width / 2 + townTheme.plinth.margin;
  const hd = layout.depth / 2 + townTheme.plinth.margin;
  return {
    x0: -hw,
    z0: -hd,
    x1: hw,
    z1: hd,
    bottom: -townTheme.plinth.depth,
    top: 1.6,
  };
}

/** The opening frame: the bakery, the plaza and the data center (townTheme.camera.focus). */
function focusBox(layout: TownLayout): GroundBox {
  const f = townTheme.camera.focus;
  const a = tileCentre(f.i0, f.j0);
  const b = tileCentre(f.i1, f.j1);
  void layout;
  return { x0: a.x, z0: a.z, x1: b.x, z1: b.z, bottom: 0, top: 1.2 };
}

/**
 * The zoom (pixels per world unit) that fits a box in the canvas, and the
 * ground point to aim at so it sits in the middle (below the HUD).
 */
function fitBox(
  box: GroundBox,
  camera: OrthographicCamera,
  size: { width: number; height: number },
): { zoom: number; x: number; z: number } {
  camera.updateMatrixWorld();
  const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  let minR = Infinity;
  let maxR = -Infinity;
  let minU = Infinity;
  let maxU = -Infinity;
  for (const x of [box.x0, box.x1])
    for (const z of [box.z0, box.z1])
      for (const y of [box.bottom, box.top]) {
        const v = new Vector3(x, y, z);
        const r = v.dot(right);
        const u = v.dot(up);
        minR = Math.min(minR, r);
        maxR = Math.max(maxR, r);
        minU = Math.min(minU, u);
        maxU = Math.max(maxU, u);
      }
  const pad = townTheme.camera.fitPaddingPx * 2;
  const hud = 60;
  const zoom = Math.min(
    (size.width - pad) / (maxR - minR),
    (size.height - pad - hud) / (maxU - minU),
  );
  // The box's middle on screen, from the camera's current aim (the
  // origin), moved down by half the HUD, back onto the ground along the
  // view direction.
  const midR = (minR + maxR) / 2;
  const midU = (maxU + minU) / 2 + hud / 2 / zoom;
  const p = right.clone().multiplyScalar(midR).addScaledVector(up, midU);
  // Slide along the view direction to the ground (y = 0).
  const k = p.y / DIRECTION.y;
  return { zoom, x: p.x - DIRECTION.x * k, z: p.z - DIRECTION.z * k };
}

/**
 * Points the camera at the district, fitted to the canvas, and runs the
 * zoom into the data center (and back out) when the view says so.
 */
function CameraRig({ layout }: { readonly layout: TownLayout }) {
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const controls = useRef<ComponentRef<typeof MapControls>>(null);
  const fit = useRef(40);
  // The fitted zoom for the controls' limits (the ref is for the frame loop).
  const [fitted, setFitted] = useState(40);
  const anim = useRef<{
    from: CameraPose;
    to: CameraPose;
    start: number;
    ms: number;
    dir: 1 | -1;
  } | null>(null);
  const home = useRef<CameraPose | null>(null);

  const place = (pose: CameraPose) => {
    const camera = get().camera as OrthographicCamera;
    const d = townTheme.camera.distance;
    camera.position.set(
      pose.x + DIRECTION.x * d,
      DIRECTION.y * d,
      pose.z + DIRECTION.z * d,
    );
    camera.zoom = pose.zoom;
    camera.lookAt(pose.x, 0, pose.z);
    camera.updateProjectionMatrix();
    controls.current?.target.set(pose.x, 0, pose.z);
  };

  useLayoutEffect(() => {
    if (size.width === 0 || size.height === 0) return;
    const camera = get().camera as OrthographicCamera;
    camera.near = 0.1;
    camera.far = townTheme.camera.distance * 4;
    place({ x: 0, z: 0, zoom: 40 });
    // The whole district sets the zoom limits and the zoom into the data
    // center; the opening frame is the story's two places, closer in.
    fit.current = fitBox(districtBox(layout), camera, size).zoom;
    setFitted(fit.current);
    place(fitBox(focusBox(layout), camera, size));
    controls.current?.update();
    // place reads only refs and the camera
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [get, size, layout]);

  useFrame(() => {
    const ui = useUi.getState();
    const camera = get().camera as OrthographicCamera;
    const ctl = controls.current;
    const now = performance.now();
    const target = ctl?.target ?? new Vector3();
    const current: CameraPose = { x: target.x, z: target.z, zoom: camera.zoom };
    const reduced = ui.reducedMotion;
    if (ui.view === "entering" && anim.current?.dir !== 1) {
      home.current = current;
      const dc = layout.dataCenter.centre;
      anim.current = {
        from: current,
        to: {
          x: dc.x,
          z: dc.z,
          zoom: fit.current * townTheme.camera.enterZoomFactor,
        },
        start: now,
        ms: reduced ? 1 : townTheme.camera.enterMs,
        dir: 1,
      };
    } else if (ui.view === "leaving" && anim.current?.dir !== -1) {
      anim.current = {
        from: current,
        to: home.current ?? { x: 0, z: 0, zoom: fit.current },
        start: now,
        ms: reduced ? 1 : townTheme.camera.leaveMs,
        dir: -1,
      };
    }
    const a = anim.current;
    if (a !== null && (ui.view === "entering" || ui.view === "leaving")) {
      const raw = Math.min(1, (now - a.start) / a.ms);
      const k = easeInOut(raw);
      place(poseAt(a.from, a.to, k));
      zoomProgress.current = a.dir === 1 ? k : 1 - k;
      if (raw >= 1) {
        ui.setView(a.dir === 1 ? "datacenter" : "town");
        if (a.dir === -1) anim.current = null;
      }
    } else if (ui.view === "town") {
      zoomProgress.current = 0;
      anim.current = null;
    }
  });

  const view = useUi((s) => s.view);
  return (
    <MapControls
      ref={controls}
      makeDefault
      enabled={view === "town"}
      enableRotate={false}
      enableDamping
      zoomToCursor
      minZoom={fitted * townTheme.camera.minZoomFactor}
      maxZoom={
        fitted *
        townTheme.camera.maxZoomFactor *
        townTheme.camera.enterZoomFactor
      }
      onChange={() => {
        // Keep the district in view: clamp the target to the plinth.
        const ctl = controls.current;
        if (ctl === null) return;
        const hw = layout.width / 2;
        const hd = layout.depth / 2;
        const cx = Math.min(hw, Math.max(-hw, ctl.target.x));
        const cz = Math.min(hd, Math.max(-hd, ctl.target.z));
        const dx = cx - ctl.target.x;
        const dz = cz - ctl.target.z;
        if (dx === 0 && dz === 0) return;
        ctl.target.x += dx;
        ctl.target.z += dz;
        ctl.object.position.x += dx;
        ctl.object.position.z += dz;
      }}
    />
  );
}

/** The labels over the bakery and the data center, as plain DOM. */
const LABELS: readonly {
  readonly id: string;
  readonly text: string;
  readonly hint?: string;
}[] = [
  { id: "bakery", text: "Bakery" },
  { id: "data-center", text: "Data center", hint: "click to look inside" },
];

function TownLabels({ labels }: { readonly labels: Labels }) {
  const view = useUi((s) => s.view);
  const grumble = useUi((s) => s.frame?.level?.grumble ?? null);
  return (
    <div
      className="town-labels"
      aria-hidden="true"
      data-hidden={view !== "town"}
    >
      {LABELS.map((l) => (
        <div
          key={l.id}
          className="town-label"
          data-id={l.id}
          ref={(el) => {
            if (el === null) labels.current.delete(l.id);
            else labels.current.set(l.id, el);
          }}
        >
          {l.text}
          {l.hint !== undefined && <small>{l.hint}</small>}
        </div>
      ))}
      {grumble !== null && (
        <div
          key={grumble.id}
          className="grumble"
          ref={(el) => {
            if (el === null) labels.current.delete("grumble");
            else labels.current.set("grumble", el);
          }}
        >
          &ldquo;{grumble.text}&rdquo;
          {grumble.count > 1 && <small>and others are waiting too</small>}
        </div>
      )}
    </div>
  );
}

function LabelTracker({
  layout,
  labels,
}: {
  readonly layout: TownLayout;
  readonly labels: Labels;
}) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const v = useMemo(() => new Vector3(), []);
  const anchors = useMemo(() => {
    const b = layout.services[0]!;
    const dc = layout.dataCenter.centre;
    return new Map([
      ["bakery", new Vector3(b.centre.x, 1.25, b.centre.z)],
      // A grumble from the crowd, above the bakery's label.
      ["grumble", new Vector3(b.centre.x, 2.1, b.centre.z)],
      ["data-center", new Vector3(dc.x, 1.15, dc.z)],
    ]);
  }, [layout]);
  useFrame(() => trackLabels(labels.current, anchors, v, camera, size));
  return null;
}

function trackLabels(
  labels: ReadonlyMap<string, HTMLDivElement>,
  anchors: ReadonlyMap<string, Vector3>,
  v: Vector3,
  camera: Camera,
  size: { readonly width: number; readonly height: number },
) {
  for (const [id, el] of labels) {
    const a = anchors.get(id);
    if (a === undefined) continue;
    v.copy(a).project(camera);
    const x = ((v.x + 1) / 2) * size.width;
    const y = ((1 - v.y) / 2) * size.height;
    el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }
}

/** The sky: a soft vertical gradient behind the diorama. */
function Sky() {
  const scene = useThree((s) => s.scene);
  useLayoutEffect(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 256;
    const ctx = canvas.getContext("2d")!;
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, townTheme.sky.top);
    g.addColorStop(1, townTheme.sky.bottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 2, 256);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    const before = scene.background;
    setBackground(scene, texture);
    return () => {
      setBackground(scene, before);
      texture.dispose();
    };
  }, [scene]);
  return null;
}

function setBackground(scene: Scene, background: Scene["background"]) {
  scene.background = background;
}
