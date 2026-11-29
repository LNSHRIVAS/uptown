// The town's Kenney models (public/models/town.glb, built by `pnpm assets`
// from the committed CC0 pack): every ground tile (streets, grass, trees,
// the square) drawn as one instanced mesh per model; the code-built
// cottages (Cottages.tsx); and the bakery dressed with an awning, a sign
// and a warm window.
import { useGLTF } from "@react-three/drei";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  Color,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type InstancedMesh,
  type Material,
} from "three";
import { cottageParts } from "./cottages";
import { Cottages } from "./Cottages";
import {
  tileCentre,
  type ServiceBuilding,
  type TownLayout,
} from "./townLayout";
import { townTheme } from "./townTheme";

export const TOWN_MODELS = `${import.meta.env.BASE_URL}models/town.glb`;

/** One mesh of a model: its geometry, material and place inside the model. */
interface Part {
  readonly geometry: BufferGeometry;
  readonly material: Material;
  readonly matrix: Matrix4;
}

/** Each model's parts, by model (scene) name. */
export function useTownModels(): ReadonlyMap<string, readonly Part[]> {
  const gltf = useGLTF(TOWN_MODELS, false, true);
  return useMemo(() => {
    const out = new Map<string, Part[]>();
    const graded = new Map<Material, Material>();
    for (const scene of gltf.scenes) {
      scene.updateMatrixWorld(true);
      const parts: Part[] = [];
      scene.traverse((o) => {
        if (o instanceof Mesh)
          parts.push({
            geometry: o.geometry as BufferGeometry,
            material: gradedMaterial(o.material as Material, graded),
            matrix: o.matrixWorld.clone(),
          });
      });
      out.set(scene.name, parts);
    }
    return out;
  }, [gltf]);
}

/**
 * Kenney's material with the town's colour grade (townTheme.kenneyGrade):
 * softer, warmer colours from the same texture, once per material.
 */
function gradedMaterial(
  material: Material,
  cache: Map<Material, Material>,
): Material {
  const done = cache.get(material);
  if (done !== undefined) return done;
  const m = material.clone();
  const g = townTheme.kenneyGrade;
  const tint = new Color(g.tint);
  const lift = new Color(g.liftColor);
  m.onBeforeCompile = (shader) => {
    shader.uniforms["gradeTint"] = { value: tint };
    shader.uniforms["gradeLift"] = { value: lift };
    shader.uniforms["gradeDesat"] = { value: g.desaturate };
    shader.uniforms["gradeLiftAmount"] = { value: g.lift };
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "void main() {",
        "uniform vec3 gradeTint;\nuniform vec3 gradeLift;\nuniform float gradeDesat;\nuniform float gradeLiftAmount;\nvoid main() {",
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        float gradeGrey = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(gradeGrey), gradeDesat) * gradeTint;
        diffuseColor.rgb = mix(diffuseColor.rgb, gradeLift, gradeLiftAmount);`,
      );
  };
  m.customProgramCacheKey = () => "uptown-kenney-grade";
  cache.set(material, m);
  return m;
}

/** Where one copy of a model goes: tile (i, j), turned, raised. */
export interface Placement {
  readonly i: number;
  readonly j: number;
  readonly turns: number;
  readonly y?: number;
  readonly scale?: number;
}

const UP = new Vector3(0, 1, 0);

export function placementMatrix(p: Placement): Matrix4 {
  const c = tileCentre(p.i, p.j);
  const s = p.scale ?? 1;
  return new Matrix4().compose(
    new Vector3(c.x, p.y ?? 0, c.z),
    new Quaternion().setFromAxisAngle(UP, (p.turns * Math.PI) / 2),
    new Vector3(s, s, s),
  );
}

/** Every placement of one model as instanced meshes (one per part). */
function Instances({
  parts,
  placements,
  castShadow,
}: {
  readonly parts: readonly Part[];
  readonly placements: readonly Placement[];
  readonly castShadow: boolean;
}) {
  return (
    <>
      {parts.map((part, k) => (
        <PartInstances
          key={k}
          part={part}
          placements={placements}
          castShadow={castShadow}
        />
      ))}
    </>
  );
}

function PartInstances({
  part,
  placements,
  castShadow,
}: {
  readonly part: Part;
  readonly placements: readonly Placement[];
  readonly castShadow: boolean;
}) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (mesh === null) return;
    const m = new Matrix4();
    placements.forEach((p, k) => {
      m.multiplyMatrices(placementMatrix(p), part.matrix);
      mesh.setMatrixAt(k, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [part, placements]);
  return (
    <instancedMesh
      ref={ref}
      args={[part.geometry, part.material, placements.length]}
      castShadow={castShadow}
      receiveShadow
    />
  );
}

/** The ground (streets, grass, trees, the square) and the houses. */
export function TownGround({ layout }: { readonly layout: TownLayout }) {
  const models = useTownModels();
  const byModel = useMemo(() => {
    const out = new Map<string, Placement[]>();
    const add = (model: string, p: Placement) => {
      const list = out.get(model) ?? [];
      list.push(p);
      out.set(model, list);
    };
    for (const t of layout.tiles) add(t.model, t);
    return out;
  }, [layout]);
  return (
    <>
      {[...byModel].map(([model, placements]) => {
        const parts = models.get(model);
        if (parts === undefined) return null;
        const flat =
          model === "grass" || model === "pavement" || model.startsWith("road");
        return (
          <Instances
            key={model}
            parts={parts}
            placements={placements}
            castShadow={!flat}
          />
        );
      })}
      <Cottages layout={layout} />
      {layout.services.map((s) => (
        <BakeryDressing key={s.id} building={s} />
      ))}
    </>
  );
}

/** The bakery: a striped awning over its front, a sign with a loaf, a warm window. */
function BakeryDressing({ building }: { readonly building: ServiceBuilding }) {
  const walls = cottageParts(
    building.i,
    building.j,
    townTheme.cottages.bakery,
    true,
  ).find((p) => p.kind === "walls")!;
  const b = townTheme.bakery;
  const front = walls.z + walls.sz / 2;
  const stripes = 8;
  const width = walls.sx + 0.04;
  return (
    <group position={[walls.x, 0, front]}>
      {/* The awning: alternating stripes, tilted out over the door and window. */}
      <group position={[0, 0.3, 0]} rotation={[0.55, 0, 0]}>
        {Array.from({ length: stripes }, (_, k) => (
          <mesh
            key={k}
            position={[-width / 2 + (width / stripes) * (k + 0.5), 0, 0.075]}
            castShadow
          >
            <boxGeometry args={[width / stripes, 0.012, 0.15]} />
            <meshStandardMaterial color={b.awning[k % 2]} roughness={0.8} />
          </mesh>
        ))}
      </group>
      {/* The sign on the gable wall above the awning: a board with a loaf. */}
      <group position={[0, walls.sy - 0.06, 0.012]}>
        <mesh castShadow>
          <boxGeometry args={[0.34, 0.1, 0.02]} />
          <meshStandardMaterial color={b.sign} roughness={0.7} />
        </mesh>
        <mesh
          position={[0, 0, 0.018]}
          rotation={[0, 0, Math.PI / 2]}
          scale={[1, 1.9, 0.7]}
        >
          <capsuleGeometry args={[0.026, 0.024, 4, 10]} />
          <meshStandardMaterial color={b.bread} roughness={0.6} />
        </mesh>
      </group>
    </group>
  );
}

useGLTF.preload(TOWN_MODELS, false, true);
