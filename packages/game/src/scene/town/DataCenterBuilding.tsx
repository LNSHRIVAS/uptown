// The data center as one cozy building at the edge of town, built in code
// so its roof can lift away: sage walls with a strip of windows that glow
// warmer with load, a red beacon on a mast that pulses with a soft glow,
// big enough to see across town, only while something inside is
// overloaded (town/townVisuals.ts dataCenterLook), and rows of little racks
// inside, seen as the camera zooms in. Clicking it zooms into the data
// center view.
import { RoundedBox } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  MeshStandardMaterial,
  NormalBlending,
  SpriteMaterial,
  type Group,
  type Sprite,
} from "three";
import { iconTexture } from "./icons";
import { useUi } from "../../store";
import type { LiveRef } from "../live";
import type { TownLayout } from "./townLayout";
import { townTheme } from "./townTheme";
import { roofLift, zoomProgress } from "./transition";
import { dataCenterLook } from "./townVisuals";

const W = 1.7;
const D = 1.6;
const H = 0.72;
const WALL = 0.06;

export function DataCenterBuilding({
  layout,
  live,
}: {
  readonly layout: TownLayout;
  readonly live: LiveRef;
}) {
  const t = townTheme.dataCenter;
  const view = useUi((s) => s.view);
  const roof = useRef<Group>(null);
  // One window material and one rack material, so one update lights them all.
  const windows = useMemo(
    () =>
      new MeshStandardMaterial({
        color: townTheme.palette.sky,
        roughness: 0.3,
      }),
    [],
  );
  const racks = useMemo(
    () => new MeshStandardMaterial({ color: t.rack, roughness: 0.6 }),
    [t.rack],
  );
  useEffect(
    () => () => {
      windows.dispose();
      racks.dispose();
    },
    [windows, racks],
  );
  const beacon = useRef<Group>(null);
  const lightMat = useRef<MeshStandardMaterial>(null);
  const glow = useRef<Sprite>(null);
  const glowMat = useMemo(
    () =>
      new SpriteMaterial({
        map: iconTexture("glow"),
        transparent: true,
        depthWrite: false,
        // Normal blending: an additive glow vanishes over the cream roof.
        blending: NormalBlending,
        opacity: t.roofGlowOpacity,
      }),
    [t.roofGlowOpacity],
  );
  useEffect(() => () => glowMat.dispose(), [glowMat]);
  const { centre } = layout.dataCenter;

  useFrame(() => {
    const l = live.current;
    const reduced = useUi.getState().reducedMotion;
    const look = dataCenterLook(l.snapshot, l.timeMs, reduced);
    for (const m of [windows, racks]) {
      m.emissive.setRGB(
        look.windowColor.r,
        look.windowColor.g,
        look.windowColor.b,
      );
      m.emissiveIntensity = look.windowIntensity;
    }
    if (beacon.current !== null && lightMat.current !== null) {
      beacon.current.visible = look.overloaded;
      lightMat.current.emissiveIntensity = 0.6 + 2.6 * look.roofLight;
    }
    if (glow.current !== null) {
      const d =
        t.roofGlowMin + (t.roofGlowMax - t.roofGlowMin) * look.roofLight;
      glow.current.scale.set(d, d, 1);
      glow.current.material.opacity =
        t.roofGlowOpacity * (0.45 + 0.55 * look.roofLight);
    }
    if (roof.current !== null) {
      const k = roofLift(zoomProgress.current);
      roof.current.position.y = H + k * townTheme.camera.roofLift;
      roof.current.rotation.z = k * 0.25;
      roof.current.visible = k < 0.999;
    }
  });

  const enter = (e: { stopPropagation: () => void; delta: number }) => {
    e.stopPropagation();
    if (e.delta > 4) return; // a pan, not a click
    const s = useUi.getState();
    if (s.view === "town") {
      s.setView("entering");
      s.setHintDone(true);
    }
  };
  const pointer = (on: boolean) => () => {
    document.body.style.cursor =
      on && useUi.getState().view === "town" ? "pointer" : "";
  };

  const wall = (
    pos: [number, number, number],
    size: [number, number, number],
  ) => (
    <mesh position={pos} castShadow receiveShadow>
      <boxGeometry args={size} />
      <meshStandardMaterial color={t.walls} roughness={0.85} />
    </mesh>
  );

  return (
    <group
      position={[centre.x, 0, centre.z]}
      onClick={enter}
      onPointerOver={pointer(true)}
      onPointerOut={pointer(false)}
    >
      {/* A low cream plinth and the inside floor. */}
      <mesh position={[0, 0.03, 0]} receiveShadow>
        <boxGeometry args={[W + 0.14, 0.06, D + 0.14]} />
        <meshStandardMaterial color={t.trim} roughness={0.9} />
      </mesh>
      <mesh position={[0, 0.065, 0]} receiveShadow>
        <boxGeometry args={[W - WALL, 0.01, D - WALL]} />
        <meshStandardMaterial color={t.floor} roughness={1} />
      </mesh>
      {/* Walls: back, left, right, and the front with a door gap. */}
      {wall([0, H / 2, -D / 2], [W, H, WALL])}
      {wall([-W / 2, H / 2, 0], [WALL, H, D])}
      {wall([W / 2, H / 2, 0], [WALL, H, D])}
      {wall([-W / 4 - 0.09, H / 2, D / 2], [W / 2 - 0.18, H, WALL])}
      {wall([W / 4 + 0.09, H / 2, D / 2], [W / 2 - 0.18, H, WALL])}
      {wall([0, H - 0.12, D / 2], [0.36, 0.24, WALL])}
      {/* The door. */}
      <mesh position={[0, 0.24, D / 2 - 0.005]}>
        <boxGeometry args={[0.32, 0.4, 0.03]} />
        <meshStandardMaterial color={townTheme.palette.wood} roughness={0.8} />
      </mesh>
      {/* Window strips on the two walls the camera sees, lit by load. */}
      <mesh position={[0, H * 0.62, D / 2 + 0.004]} material={windows}>
        <boxGeometry args={[W - 0.2, 0.12, 0.012]} />
      </mesh>
      <mesh position={[W / 2 + 0.004, H * 0.62, 0]} material={windows}>
        <boxGeometry args={[0.012, 0.12, D - 0.2]} />
      </mesh>
      {/* Inside: two rows of racks with blinking-warm fronts, seen on the
          way in. Once inside, the data center view's room stands here, so
          the town's last frame (seen round it) shows the building empty. */}
      <group visible={view !== "datacenter"}>
        {[-0.35, 0.3].map((z) =>
          [-0.55, -0.18, 0.18, 0.55].map((x) => (
            <mesh
              key={`${x},${z}`}
              position={[x, 0.27, z]}
              castShadow
              material={racks}
            >
              <boxGeometry args={[0.24, 0.42, 0.22]} />
            </mesh>
          )),
        )}
      </group>
      {/* The roof: a slate slab with a cream rim, a little antenna and the red light. */}
      <group ref={roof} position={[0, H, 0]}>
        <RoundedBox
          args={[W + 0.12, 0.08, D + 0.12]}
          radius={0.03}
          position={[0, 0.04, 0]}
          castShadow
        >
          <meshStandardMaterial color={t.roof} roughness={0.8} />
        </RoundedBox>
        <mesh position={[0, 0.1, 0]}>
          <boxGeometry args={[W - 0.2, 0.04, D - 0.2]} />
          <meshStandardMaterial color={t.trim} roughness={0.9} />
        </mesh>
        <mesh position={[-0.45, 0.22, -0.4]} castShadow>
          <cylinderGeometry args={[0.012, 0.012, 0.22, 6]} />
          <meshStandardMaterial color={townTheme.palette.slate} />
        </mesh>
        <mesh position={[0.35, 0.18, -0.2]} castShadow>
          <boxGeometry args={[0.32, 0.1, 0.24]} />
          <meshStandardMaterial
            color={townTheme.palette.creamDeep}
            roughness={0.9}
          />
        </mesh>
        {/* The beacon: a mast, a red lamp and its glow, only when overloaded. */}
        <group ref={beacon} position={[0.5, 0.12, 0.45]} visible={false}>
          <mesh position={[0, t.roofLightMast / 2, 0]} castShadow>
            <cylinderGeometry args={[0.018, 0.024, t.roofLightMast, 8]} />
            <meshStandardMaterial color={townTheme.palette.slate} />
          </mesh>
          <mesh position={[0, t.roofLightMast + t.roofLightRadius * 0.7, 0]}>
            <sphereGeometry args={[t.roofLightRadius, 20, 14]} />
            <meshStandardMaterial
              ref={lightMat}
              color={t.roofLightColor}
              emissive={t.roofLightColor}
              emissiveIntensity={1}
              toneMapped={false}
            />
          </mesh>
          <sprite
            ref={glow}
            material={glowMat}
            position={[0, t.roofLightMast + t.roofLightRadius * 0.7, 0]}
            renderOrder={3}
          />
        </group>
      </group>
    </group>
  );
}
