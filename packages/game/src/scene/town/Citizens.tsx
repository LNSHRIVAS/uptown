// The town's citizens, all instanced: rounded bodies, heads, some hats and
// bags, walking from their houses to the bakery with a gentle bob, waiting
// outside it in a crowd sized by Little's law, and leaving with a heart, a
// check or a storm cloud. A few more sit on the plaza's benches (cosmetic,
// always there). Every number comes from town/townVisuals.ts and
// town/citizens.ts; this component only places instances.
import { useFrame, useThree } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import {
  Color,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Vector3,
  CapsuleGeometry,
  SphereGeometry,
  CylinderGeometry,
  BoxGeometry,
} from "three";
import { useUi } from "../../store";
import type { Live, LiveRef } from "../live";
import type { Camera } from "three";
import { slotScale } from "../visuals";
import {
  citizenLook,
  emptyCitizens,
  hash01,
  iconPhase,
  stepCitizens,
  walkerPose,
  type CitizenState,
} from "./citizens";
import { iconTexture, type IconKind } from "./icons";
import { assignServices, type TownLayout } from "./townLayout";
import { townProps, type Facing } from "./townProps";
import { townTheme } from "./townTheme";
import { serviceLook } from "./townVisuals";

const MAX = townTheme.citizens.max.high;

interface Meshes {
  readonly body: InstancedMesh;
  readonly head: InstancedMesh;
  readonly hat: InstancedMesh;
  readonly bag: InstancedMesh;
  readonly icons: Record<FigureIcon, InstancedMesh>;
}

interface Temps {
  readonly o: Object3D;
  readonly m: Matrix4;
  readonly v: Vector3;
  readonly s: Vector3;
  readonly color: Color;
}
/** The icons over citizens' heads. */
type FigureIcon = Extract<IconKind, "heart" | "check" | "cloud" | "bubble">;
const ICON_KINDS: readonly FigureIcon[] = ["heart", "check", "cloud", "bubble"];
/** Crowd figures take looks from ids far from the walkers'. */
const CROWD_ID = 1_000_000;
/** So do the citizens sitting on the plaza's benches. */
const SEATED_ID = 2_000_000;

export function Citizens({
  layout,
  live,
}: {
  readonly layout: TownLayout;
  readonly live: LiveRef;
}) {
  const c = townTheme.citizens;
  const camera = useThree((s) => s.camera);
  const state = useRef<CitizenState>(emptyCitizens(layout.services.length));
  const seated = useMemo(() => townProps(layout).seated, [layout]);

  const meshes = useMemo((): Meshes => {
    const standard = () => new MeshStandardMaterial({ roughness: 0.75 });
    const make = (geometry: ConstructorParameters<typeof InstancedMesh>[0]) => {
      const m = new InstancedMesh(geometry, standard(), MAX);
      m.castShadow = true;
      m.count = 0;
      m.frustumCulled = false;
      m.setColorAt(0, new Color());
      return m;
    };
    const body = make(
      new CapsuleGeometry(c.bodyRadius, c.bodyHeight - 2 * c.bodyRadius, 4, 10),
    );
    const head = make(new SphereGeometry(c.headRadius, 12, 10));
    const hat = make(
      new CylinderGeometry(
        c.headRadius * 0.75,
        c.headRadius * 1.05,
        c.headRadius * 0.9,
        10,
      ),
    );
    const bag = make(new BoxGeometry(0.03, 0.035, 0.02));
    const icons = Object.fromEntries(
      ICON_KINDS.map((k) => {
        const m = new InstancedMesh(
          new PlaneGeometry(1, 1),
          new MeshBasicMaterial({
            map: iconTexture(k),
            transparent: true,
            depthWrite: false,
            side: DoubleSide,
          }),
          MAX,
        );
        m.count = 0;
        m.frustumCulled = false;
        m.renderOrder = 2;
        return [k, m];
      }),
    ) as unknown as Record<FigureIcon, InstancedMesh>;
    return { body, head, hat, bag, icons };
  }, [c]);

  const tmp = useMemo(
    (): Temps => ({
      o: new Object3D(),
      m: new Matrix4(),
      v: new Vector3(),
      s: new Vector3(),
      color: new Color(),
    }),
    [],
  );

  useFrame(() =>
    drawFrame({ meshes, tmp, state, layout, seated }, live.current, camera),
  );

  return (
    <>
      <primitive object={meshes.body} />
      <primitive object={meshes.head} />
      <primitive object={meshes.hat} />
      <primitive object={meshes.bag} />
      {ICON_KINDS.map((k) => (
        <primitive key={k} object={meshes.icons[k]} />
      ))}
    </>
  );
}

interface Drawing {
  readonly meshes: Meshes;
  readonly tmp: Temps;
  readonly state: { current: CitizenState };
  readonly layout: TownLayout;
  readonly seated: readonly Facing[];
}

/** One frame: step the walkers, then place every instance. */
function drawFrame(d: Drawing, l: Live, camera: Camera) {
  const { meshes, tmp, state, layout, seated } = d;
  const c = townTheme.citizens;
  const ui = useUi.getState();
  const quality = ui.quality;
  const reduced = ui.reducedMotion;
  const max = c.max[quality];
  const entries = ui.frame?.scenario.map.entries ?? [];
  const services = assignServices(layout, entries);
  const looks = layout.services.map((b) => {
    const s = services.find((x) => x.building.id === b.id);
    return s === undefined
      ? null
      : serviceLook(l.snapshot, s.entry, entries.length === 1, quality);
  });
  state.current = stepCitizens(
    state.current,
    looks.map((look) => ({
      walkersPerSecond: look?.walkersPerSecond ?? 0,
      errorShare: look?.stats.errorShare ?? 0,
      crowd: look?.crowd ?? 0,
      icon: look?.icon ?? "heart",
    })),
    layout,
    l.dt,
    l.timeMs,
    max,
  );

  const { body, head, hat, bag, icons } = meshes;
  let n = 0;
  let nh = 0;
  let nb = 0;
  const iconCount: Record<FigureIcon, number> = {
    heart: 0,
    check: 0,
    cloud: 0,
    bubble: 0,
  };
  const placeIcon = (
    kind: FigureIcon,
    x: number,
    y: number,
    z: number,
    size: number,
  ) => {
    const mesh = icons[kind];
    const k = iconCount[kind]++;
    tmp.s.set(size, size, size);
    tmp.v.set(x, y, z);
    tmp.m.compose(tmp.v, camera.quaternion, tmp.s);
    mesh.setMatrixAt(k, tmp.m);
  };

  const figure = (
    id: number,
    x: number,
    z: number,
    heading: number,
    lift: number,
    grow: number,
    sway: number,
    /** Sitting: a shorter body (the legs are folded under the seat). */
    sitting = false,
  ): number => {
    if (n >= max || grow <= 0) return 0;
    const look = citizenLook(id);
    const fold = sitting ? c.sittingHeight : 1;
    const h = c.bodyHeight * look.height * grow * fold;
    const w = look.width * grow;
    const o = tmp.o;
    o.position.set(x, lift + h / 2, z);
    o.rotation.set(0, heading, sway);
    o.scale.set(w, look.height * grow * fold, w);
    o.updateMatrix();
    body.setMatrixAt(n, o.matrix);
    body.setColorAt(n, tmp.color.set(look.clothes));
    const headR = c.headRadius * look.head * grow;
    const top = lift + h + headR * 0.85;
    o.position.set(x + Math.sin(sway) * -h * 0.5, top, z);
    o.scale.setScalar(look.head * grow);
    o.updateMatrix();
    head.setMatrixAt(n, o.matrix);
    head.setColorAt(n, tmp.color.set(look.skin));
    if (look.hat !== null) {
      o.position.y = top + headR * 0.8;
      o.updateMatrix();
      hat.setMatrixAt(nh, o.matrix);
      hat.setColorAt(nh, tmp.color.set(look.hat));
      nh++;
    }
    if (look.bag !== null) {
      // At the right hip, turned with the citizen.
      const side = c.bodyRadius * look.width * grow * 1.15;
      o.position.set(
        x + Math.cos(heading) * side,
        lift + h * 0.42,
        z - Math.sin(heading) * side,
      );
      o.scale.setScalar(grow);
      o.updateMatrix();
      bag.setMatrixAt(nb, o.matrix);
      bag.setColorAt(nb, tmp.color.set(look.bag));
      nb++;
    }
    n++;
    return top + headR;
  };

  // The crowd outside each service's building.
  layout.services.forEach((b, si) => {
    const look = looks[si];
    if (look === null || look === undefined) return;
    const shown = Math.ceil(look.crowd);
    for (let k = 0; k < shown && k < b.crowdSlots.length; k++) {
      const p = b.crowdSlots[k]!;
      const id = CROWD_ID + si * 1000 + k;
      const heading = Math.atan2(b.door.x - p.x, b.door.z - p.z);
      const sway = reduced
        ? 0
        : townTheme.crowd.swayAngle *
          Math.sin(
            (2 * Math.PI * l.timeMs) / townTheme.crowd.swayMs +
              hash01(id, 40) * 6.28,
          );
      const top = figure(
        id,
        p.x,
        p.z,
        heading,
        0,
        slotScale(look.crowd, k),
        sway,
      );
      // Loading bubbles over a spread-out share of them.
      if (top > 0 && hash01(id, 41) < look.loading) {
        const pulse = reduced
          ? 1
          : 1 +
            0.08 *
              Math.sin((2 * Math.PI * l.timeMs) / townTheme.loading.dotsMs + k);
        placeIcon(
          "bubble",
          p.x,
          top + 0.09,
          p.z,
          townTheme.loading.bubbleSize * pulse,
        );
      }
    }
  });

  // The plaza's regulars, sitting on its benches.
  seated.forEach((p, k) => {
    figure(SEATED_ID + k, p.x, p.z, p.heading, c.seatHeight, 1, 0, true);
  });

  // The walkers, with their hearts, checks and clouds.
  for (const w of state.current.walkers) {
    const pose = walkerPose(w, layout, l.timeMs, reduced);
    const top = figure(w.id, pose.x, pose.z, pose.heading, pose.bob, 1, 0);
    if (top > 0 && w.icon !== null) {
      const ph = iconPhase(w.icon, w.iconAt, l.timeMs);
      const size =
        w.icon === "cloud"
          ? townTheme.outcomes.cloudSize
          : townTheme.outcomes.iconSize;
      if (ph.scale > 0)
        placeIcon(
          w.icon,
          pose.x,
          top + 0.08 + ph.rise,
          pose.z,
          size * ph.scale,
        );
    }
  }

  body.count = n;
  head.count = n;
  hat.count = nh;
  bag.count = nb;
  for (const m of [body, head, hat, bag]) {
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor !== null) m.instanceColor.needsUpdate = true;
  }
  for (const k of ICON_KINDS) {
    icons[k].count = iconCount[k];
    icons[k].instanceMatrix.needsUpdate = true;
  }
}
