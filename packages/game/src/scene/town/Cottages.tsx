// The town's cottages (town/cottages.ts) as instanced meshes: one per part
// kind (walls, roofs, doors, windows, chimneys), each instance coloured
// from the palette. Windows glow softly, like an afternoon indoors.
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  BoxGeometry,
  Color,
  ExtrudeGeometry,
  Matrix4,
  Quaternion,
  Shape,
  Vector3,
  type BufferGeometry,
  type InstancedMesh,
} from "three";
import {
  townCottages,
  type CottagePart,
  type CottagePartKind,
} from "./cottages";
import type { TownLayout } from "./townLayout";
import { townTheme } from "./townTheme";

/** A unit gabled roof: a triangular prism 1 wide (x), 1 high, 1 deep (z), base at y = 0. */
function roofGeometry(): BufferGeometry {
  const shape = new Shape();
  shape.moveTo(-0.5, 0);
  shape.lineTo(0.5, 0);
  shape.lineTo(0, 1);
  shape.closePath();
  const g = new ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  // The triangle faces the street (its ridge runs front to back): turn it
  // so the ridge runs along x, then centre it.
  g.translate(0, 0, -0.5);
  g.rotateY(Math.PI / 2);
  return g;
}

const KINDS: readonly CottagePartKind[] = [
  "walls",
  "roof",
  "door",
  "window",
  "chimney",
];

export function Cottages({ layout }: { readonly layout: TownLayout }) {
  const parts = useMemo(() => townCottages(layout), [layout]);
  const geometries = useMemo(
    () => ({ box: new BoxGeometry(1, 1, 1), roof: roofGeometry() }),
    [],
  );
  return (
    <>
      {KINDS.map((kind) => (
        <PartMeshes
          key={kind}
          kind={kind}
          parts={parts.filter((p) => p.kind === kind)}
          geometry={kind === "roof" ? geometries.roof : geometries.box}
        />
      ))}
    </>
  );
}

function PartMeshes({
  kind,
  parts,
  geometry,
}: {
  readonly kind: CottagePartKind;
  readonly parts: readonly CottagePart[];
  readonly geometry: BufferGeometry;
}) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    if (ref.current !== null) place(ref.current, parts);
  }, [parts]);
  const glow = kind === "window";
  const c = townTheme.cottages;
  return (
    <instancedMesh
      ref={ref}
      args={[geometry, undefined, parts.length]}
      castShadow={!glow}
      receiveShadow
    >
      <meshStandardMaterial
        roughness={kind === "window" ? 0.3 : 0.85}
        emissive={glow ? c.window : "#000000"}
        emissiveIntensity={glow ? c.windowGlow : 0}
      />
    </instancedMesh>
  );
}

function place(mesh: InstancedMesh, parts: readonly CottagePart[]) {
  const m = new Matrix4();
  const q = new Quaternion();
  const color = new Color();
  parts.forEach((p, k) => {
    // Boxes are centred on (x, y, z); the roof's base sits at y.
    m.compose(new Vector3(p.x, p.y, p.z), q, new Vector3(p.sx, p.sy, p.sz));
    mesh.setMatrixAt(k, m);
    mesh.setColorAt(k, color.set(p.color));
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}
