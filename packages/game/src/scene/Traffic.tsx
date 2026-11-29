// Traffic along the cables: glowing packets for live requests, parcels for
// jobs, faded ghosts for abandoned (wasted) work. Each class is one
// instanced mesh for the whole scene, a few hundred instances at most
// (theme.traffic.maxPackets). How many run on each cable and how fast
// comes from scene/visuals.ts; this file only moves them.
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { CircleGeometry, InstancedMesh, Object3D } from "three";
import { DOOR } from "../worker-api";
import { facingCamera, type SceneLayout } from "./layout";
import type { LiveRef } from "./live";
import { softDisc } from "./textures";
import { theme } from "./theme";
import {
  cableTraffic,
  packetsOnCable,
  pathOf,
  pointAlong,
  type PacketKind,
} from "./visuals";

const KINDS: readonly PacketKind[] = ["live", "job", "ghost"];
/** Where each class's slots start, as a share of the slot spacing, so they do not overlap. */
/** Reused to build instance matrices. */
const SCRATCH = new Object3D();
const STAGGER: Record<PacketKind, number> = { live: 0, job: 0.5, ghost: 0.25 };

export function Traffic({
  layout,
  live,
}: {
  readonly layout: SceneLayout;
  readonly live: LiveRef;
}) {
  const tr = theme.traffic;
  const paths = useMemo(
    () => layout.cables.map((c) => pathOf(c.points)),
    [layout],
  );
  // How many cable lengths each cable's packets have travelled: speed
  // changes integrate smoothly instead of jumping the packets.
  const progress = useRef<number[]>([]);
  const liveMesh = useRef<InstancedMesh>(null);
  const jobMesh = useRef<InstancedMesh>(null);
  const ghostMesh = useRef<InstancedMesh>(null);
  const haloMesh = useRef<InstancedMesh>(null);
  // A disc turned to face the isometric camera.
  const haloGeometry = useMemo(
    () =>
      new CircleGeometry(tr.haloRadius, 20)
        .rotateX(facingCamera().x)
        .rotateY(facingCamera().y),
    [tr.haloRadius],
  );

  useFrame(() => {
    const meshes: Record<PacketKind, InstancedMesh | null> = {
      live: liveMesh.current,
      job: jobMesh.current,
      ghost: ghostMesh.current,
    };
    const l = live.current;
    const step = l.dt; // 0 while paused: the packets hold still
    const edges = layout.cables.map((c, i) => {
      const e = l.edges[i];
      const matches = e !== undefined && e.from === c.from && e.to === c.to;
      // The door's cable carries what comes in: its entry's arrivals.
      const door = c.from === DOOR && !matches;
      return {
        liveRate: matches
          ? e.liveRate
          : door
            ? (l.nodes.get(c.to)?.arrivalRate ?? 0)
            : 0,
        jobRate: matches ? e.jobRate : 0,
        abandonedRate: matches ? e.abandonedRate : 0,
        responseMs: l.nodes.get(c.to)?.responseMs ?? null,
      };
    });
    const traffic = cableTraffic(edges);
    const used: Record<PacketKind, number> = { live: 0, job: 0, ghost: 0 };
    traffic.forEach((t, i) => {
      const path = paths[i]!;
      if (path.length <= 0) return;
      const p = (progress.current[i] ?? 0) + (step * t.speed) / path.length;
      progress.current[i] = p % 1;
      for (const kind of KINDS) {
        const mesh = meshes[kind];
        if (mesh === null) continue;
        const shift = STAGGER[kind] / tr.perCable;
        for (const packet of packetsOnCable(p + shift, t[kind], tr.perCable)) {
          if (used[kind] >= tr.maxPackets) break;
          const at = pointAlong(path, packet.along);
          SCRATCH.position.set(at.x, at.y + tr.lift, at.z);
          SCRATCH.scale.setScalar(packet.scale);
          SCRATCH.updateMatrix();
          if (kind === "live")
            haloMesh.current?.setMatrixAt(used.live, SCRATCH.matrix);
          mesh.setMatrixAt(used[kind]++, SCRATCH.matrix);
        }
      }
    });
    for (const kind of KINDS) {
      const mesh = meshes[kind];
      if (mesh === null) continue;
      mesh.count = used[kind];
      mesh.instanceMatrix.needsUpdate = true;
    }
    const halo = haloMesh.current;
    if (halo !== null) {
      halo.count = used.live;
      halo.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <>
      <instancedMesh
        ref={liveMesh}
        args={[undefined, undefined, tr.maxPackets]}
        frustumCulled={false}
        raycast={() => null}
      >
        <sphereGeometry args={[tr.packetRadius, 12, 8]} />
        <meshBasicMaterial color={tr.packetColor} toneMapped={false} />
      </instancedMesh>
      {/* The live packets' glow: a soft disc facing the camera. */}
      <instancedMesh
        ref={haloMesh}
        args={[undefined, undefined, tr.maxPackets]}
        frustumCulled={false}
        raycast={() => null}
      >
        <primitive object={haloGeometry} attach="geometry" />
        <meshBasicMaterial
          color={tr.packetColor}
          map={softDisc()}
          transparent
          opacity={tr.haloOpacity}
          depthWrite={false}
          toneMapped={false}
        />
      </instancedMesh>
      <instancedMesh
        ref={jobMesh}
        args={[undefined, undefined, tr.maxPackets]}
        frustumCulled={false}
        castShadow
        raycast={() => null}
      >
        <boxGeometry args={[tr.parcelSize, tr.parcelSize, tr.parcelSize]} />
        <meshStandardMaterial color={tr.parcelColor} roughness={0.7} />
      </instancedMesh>
      <instancedMesh
        ref={ghostMesh}
        args={[undefined, undefined, tr.maxPackets]}
        frustumCulled={false}
        raycast={() => null}
      >
        <sphereGeometry args={[tr.packetRadius, 12, 8]} />
        <meshBasicMaterial
          color={tr.ghostColor}
          transparent
          opacity={tr.ghostOpacity}
          depthWrite={false}
        />
      </instancedMesh>
    </>
  );
}
