// The town's Kenney models (public/models/town.glb, built by `pnpm assets`
// from the committed CC0 kits): the ground tiles (streets, grass, the
// plaza), the houses (City Kit Suburban, repainted into the palette per
// style, town/colormap.ts) and the props (Nature Kit trees, flowers and
// bushes, the gardens' fences and paths, town/townProps.ts), each model
// drawn as one instanced mesh per part. Plus the code-built bits: the
// bakery (Cottages.tsx) dressed with an awning and its signs, the benches
// and the mailboxes (Props.tsx).
import { useGLTF } from "@react-three/drei";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  CanvasTexture,
  Color,
  SRGBColorSpace,
  type MeshStandardMaterial,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type InstancedMesh,
  type Material,
} from "three";
import { houseSwatches, recolour } from "./colormap";
import { cottageParts } from "./cottages";
import { Cottages } from "./Cottages";
import { iconTexture } from "./icons";
import { CodeProps } from "./Props";
import {
  tileCentre,
  type ServiceBuilding,
  type TownLayout,
} from "./townLayout";
import { townProps, type Prop } from "./townProps";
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
            material: o.material as Material,
            matrix: o.matrixWorld.clone(),
          });
      });
      out.set(scene.name, parts);
    }
    // Grade every material once (shared by the models that share it).
    for (const [name, parts] of out)
      out.set(
        name,
        parts.map((p) => ({
          ...p,
          material: gradedMaterial(p.material, graded),
        })),
      );
    return out;
  }, [gltf]);
}

/** The Suburban kit's models that are not houses: they take style 0's colours. */
const SUBURBAN_PROPS = new Set([
  "fence",
  "path-stones-long",
  "planter",
  "tree-large",
  "tree-small",
]);

const isSuburban = (model: string) =>
  model.startsWith("building-type-") || SUBURBAN_PROPS.has(model);

/**
 * The Suburban kit's material with its colormap repainted for a house
 * style (town/colormap.ts), graded like every Kenney material. One per
 * source material and style.
 */
function styledMaterial(
  source: Material,
  style: number,
  cache: Map<string, Material>,
): Material {
  const key = `${source.uuid}:${style}`;
  const done = cache.get(key);
  if (done !== undefined) return done;
  const m = source.clone() as MeshStandardMaterial;
  const map = (source as MeshStandardMaterial).map;
  const image = map?.image as CanvasImageSource & {
    width: number;
    height: number;
  };
  if (map !== null && map !== undefined && image !== undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    data.data.set(
      recolour(
        data.data,
        canvas.width,
        canvas.height,
        houseSwatches(style, townTheme),
      ),
    );
    ctx.putImageData(data, 0, 0);
    const tex = new CanvasTexture(canvas);
    tex.flipY = map.flipY;
    tex.colorSpace = SRGBColorSpace;
    tex.wrapS = map.wrapS;
    tex.wrapT = map.wrapT;
    tex.magFilter = map.magFilter;
    tex.minFilter = map.minFilter;
    tex.channel = map.channel;
    m.map = tex;
  }
  grade(m);
  cache.set(key, m);
  return m;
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
  // The Nature Kit leaves metalness unset, which glTF reads as fully
  // metallic (black without an environment map): every Kenney model here
  // is painted, not metal.
  if ("metalness" in m) (m as MeshStandardMaterial).metalness = 0;
  grade(m);
  // Remember the source, so a style can repaint its texture.
  m.userData["source"] = material;
  cache.set(material, m);
  return m;
}

/** Adds the town's colour grade to a material's shader. */
function grade(m: Material) {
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

/** A prop's place in the world. */
export function propMatrix(p: Prop): Matrix4 {
  return new Matrix4().compose(
    new Vector3(p.x, p.y, p.z),
    new Quaternion().setFromAxisAngle(UP, p.turn),
    new Vector3(p.scale, p.scale, p.scale),
  );
}

/** Every copy of one model (by its places) as instanced meshes, one per part. */
function Instances({
  parts,
  places,
  castShadow,
  material,
}: {
  readonly parts: readonly Part[];
  readonly places: readonly Matrix4[];
  readonly castShadow: boolean;
  /** Each part's material, if not its own (a house style's). */
  readonly material?: (m: Material) => Material;
}) {
  return (
    <>
      {parts.map((part, k) => (
        <PartInstances
          key={k}
          part={part}
          material={material?.(part.material) ?? part.material}
          places={places}
          castShadow={castShadow}
        />
      ))}
    </>
  );
}

function PartInstances({
  part,
  material,
  places,
  castShadow,
}: {
  readonly part: Part;
  readonly material: Material;
  readonly places: readonly Matrix4[];
  readonly castShadow: boolean;
}) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (mesh === null) return;
    const m = new Matrix4();
    places.forEach((p, k) => {
      m.multiplyMatrices(p, part.matrix);
      mesh.setMatrixAt(k, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [part, places]);
  return (
    <instancedMesh
      // A new count needs a new mesh.
      key={places.length}
      ref={ref}
      args={[part.geometry, material, places.length]}
      castShadow={castShadow}
      receiveShadow
    />
  );
}

/** Model → its places, in the order given. */
function groupBy<T>(
  items: readonly T[],
  key: (t: T) => string,
  matrix: (t: T) => Matrix4,
): Map<string, Matrix4[]> {
  const out = new Map<string, Matrix4[]>();
  for (const it of items) {
    const k = key(it);
    const list = out.get(k) ?? [];
    list.push(matrix(it));
    out.set(k, list);
  }
  return out;
}

/** The ground tiles, the houses, the props (trees, gardens, the plaza) and the bakery. */
export function TownGround({ layout }: { readonly layout: TownLayout }) {
  const models = useTownModels();
  const props = useMemo(() => townProps(layout), [layout]);
  const styled = useMemo(() => new Map<string, Material>(), []);
  const tiles = useMemo(
    () => groupBy(layout.tiles, (t) => t.model, placementMatrix),
    [layout],
  );
  // Houses by model and style: each style is its own repainted material.
  const houses = useMemo(() => {
    const h = townTheme.houses;
    return groupBy(
      layout.houses,
      (house) => `${house.model}|${house.style}`,
      (house) => {
        const c = tileCentre(house.i, house.j);
        // Kenney's houses are centred on their origin, 1.03 deep.
        const half = (1.03 * h.scale) / 2;
        return new Matrix4().compose(
          new Vector3(c.x, 0, c.z - 0.5 + h.setback + half),
          new Quaternion().setFromAxisAngle(UP, (house.turns * Math.PI) / 2),
          new Vector3(h.scale, h.scale, h.scale),
        );
      },
    );
  }, [layout]);
  const propPlaces = useMemo(
    () => groupBy(props.models, (p) => p.model, propMatrix),
    [props],
  );
  const restyle = (style: number) => (m: Material) =>
    styledMaterial(
      (m.userData["source"] as Material | undefined) ?? m,
      style,
      styled,
    );
  return (
    <>
      {[...tiles].map(([model, places]) => {
        const parts = models.get(model);
        if (parts === undefined) return null;
        const flat =
          model === "grass" || model === "pavement" || model.startsWith("road");
        return (
          <Instances
            key={model}
            parts={parts}
            places={places}
            castShadow={!flat}
          />
        );
      })}
      {[...houses].map(([key, places]) => {
        const [model, style] = key.split("|") as [string, string];
        const parts = models.get(model);
        if (parts === undefined) return null;
        return (
          <Instances
            key={key}
            parts={parts}
            places={places}
            castShadow
            material={restyle(Number(style))}
          />
        );
      })}
      {[...propPlaces].map(([model, places]) => {
        const parts = models.get(model);
        if (parts === undefined) return null;
        return (
          <Instances
            key={model}
            parts={parts}
            places={places}
            castShadow={model !== "path-stones-long"}
            material={isSuburban(model) ? restyle(0) : undefined}
          />
        );
      })}
      <CodeProps props={props} />
      <Cottages layout={layout} />
      {layout.services.map((s) => (
        <BakeryDressing key={s.id} building={s} />
      ))}
    </>
  );
}

/**
 * The bakery, the town's landmark: a striped awning over its front, a
 * board with a loaf over the awning, and a sign with a loaf hanging from a
 * bracket at its east corner, turned to face along the street so it reads
 * from the camera and from down the road.
 */
function BakeryDressing({ building }: { readonly building: ServiceBuilding }) {
  const walls = cottageParts(
    building.centre,
    townTheme.cottages.bakery,
    true,
  ).find((p) => p.kind === "walls")!;
  const b = townTheme.bakery;
  const bread = iconTexture("bread");
  const front = walls.z + walls.sz / 2;
  const stripes = 12;
  const width = walls.sx + 0.04;
  const sign = b.hangingSign;
  return (
    <group position={[walls.x, 0, front]}>
      {/* The awning: alternating stripes, tilted out over the door and window. */}
      <group position={[0, 0.4, 0]} rotation={[0.55, 0, 0]}>
        {Array.from({ length: stripes }, (_, k) => (
          <mesh
            key={k}
            position={[-width / 2 + (width / stripes) * (k + 0.5), 0, 0.1]}
            castShadow
          >
            <boxGeometry args={[width / stripes, 0.014, 0.2]} />
            <meshStandardMaterial color={b.awning[k % 2]} roughness={0.8} />
          </mesh>
        ))}
      </group>
      {/* The board over the awning, with a loaf. */}
      <mesh position={[0, walls.sy - 0.08, 0.014]} castShadow>
        <boxGeometry args={[0.62, 0.15, 0.024]} />
        <meshStandardMaterial color={b.signEdge} roughness={0.7} />
      </mesh>
      <mesh position={[0, walls.sy - 0.08, 0.028]}>
        <planeGeometry args={[0.58, 0.13]} />
        <meshStandardMaterial color={b.sign} roughness={0.7} />
      </mesh>
      <mesh position={[0, walls.sy - 0.08, 0.03]}>
        <planeGeometry args={[0.13, 0.13]} />
        <meshStandardMaterial map={bread} transparent roughness={0.7} />
      </mesh>
      {/* The hanging sign: a bracket out from the east corner, a board on it. */}
      <group position={[walls.sx / 2 - 0.04, walls.sy * 0.78, 0]}>
        <mesh position={[0, 0, b.bracket / 2]} castShadow>
          <boxGeometry args={[0.02, 0.02, b.bracket]} />
          <meshStandardMaterial color={townTheme.palette.ink} roughness={0.6} />
        </mesh>
        <group position={[0, -0.03 - sign / 2, b.bracket - sign / 2 - 0.02]}>
          <mesh castShadow>
            <boxGeometry args={[0.03, sign, sign]} />
            <meshStandardMaterial color={b.signEdge} roughness={0.7} />
          </mesh>
          {/* Both faces carry the loaf. */}
          {[1, -1].map((side) => (
            <mesh
              key={side}
              position={[side * 0.016, 0, 0]}
              rotation={[0, (side * Math.PI) / 2, 0]}
            >
              <planeGeometry args={[sign * 0.92, sign * 0.92]} />
              <meshStandardMaterial map={bread} roughness={0.7} />
            </mesh>
          ))}
        </group>
      </group>
    </group>
  );
}

useGLTF.preload(TOWN_MODELS, false, true);
