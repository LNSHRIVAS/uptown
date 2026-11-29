// The code-built props (neither Kenney kit has them): the plaza's benches
// and each house's mailbox, a few boxes each, in the palette. Places come
// from town/townProps.ts; every part kind is one instanced mesh.
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  BoxGeometry,
  Euler,
  Matrix4,
  Quaternion,
  Vector3,
  type InstancedMesh,
} from "three";
import type { Facing, TownProps } from "./townProps";
import { townTheme } from "./townTheme";

/** One box of a prop, in the prop's own frame (front to +z), sizes in world units. */
interface Box {
  readonly at: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly color: string;
}

const bench = townTheme.props.bench;
const mail = townTheme.props.mailbox;

/** A park bench, facing +z: legs, a slatted seat and a back. */
const BENCH: readonly Box[] = [
  ...[-0.13, 0.13].flatMap((x): Box[] => [
    { at: [x, 0.035, 0.02], size: [0.018, 0.07, 0.018], color: bench.legs },
    { at: [x, 0.035, -0.03], size: [0.018, 0.07, 0.018], color: bench.legs },
    { at: [x, 0.1, -0.045], size: [0.018, 0.1, 0.018], color: bench.legs },
  ]),
  { at: [0, 0.075, 0.012], size: [0.32, 0.014, 0.034], color: bench.seat },
  { at: [0, 0.075, -0.026], size: [0.32, 0.014, 0.034], color: bench.seat },
  { at: [0, 0.12, -0.05], size: [0.32, 0.03, 0.012], color: bench.seat },
  { at: [0, 0.158, -0.05], size: [0.32, 0.03, 0.012], color: bench.seat },
];

/** A mailbox on a post, its door to the street (+z) and its flag up. */
const MAILBOX: readonly Box[] = [
  { at: [0, 0.07, 0], size: [0.018, 0.14, 0.018], color: mail.post },
  { at: [0, 0.155, 0.005], size: [0.045, 0.04, 0.075], color: mail.box },
  { at: [0.026, 0.18, -0.01], size: [0.006, 0.04, 0.016], color: mail.flag },
];

export function CodeProps({ props }: { readonly props: TownProps }) {
  const geometry = useMemo(() => new BoxGeometry(1, 1, 1), []);
  return (
    <>
      <BoxProps boxes={BENCH} places={props.benches} geometry={geometry} />
      <BoxProps boxes={MAILBOX} places={props.mailboxes} geometry={geometry} />
    </>
  );
}

/** Every box of a prop at every place, one instanced mesh per box. */
function BoxProps({
  boxes,
  places,
  geometry,
}: {
  readonly boxes: readonly Box[];
  readonly places: readonly Facing[];
  readonly geometry: BoxGeometry;
}) {
  return (
    <>
      {boxes.map((box, k) => (
        <BoxInstances key={k} box={box} places={places} geometry={geometry} />
      ))}
    </>
  );
}

function BoxInstances({
  box,
  places,
  geometry,
}: {
  readonly box: Box;
  readonly places: readonly Facing[];
  readonly geometry: BoxGeometry;
}) {
  const ref = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (mesh === null) return;
    const local = new Matrix4().compose(
      new Vector3(...box.at),
      new Quaternion(),
      new Vector3(...box.size),
    );
    const m = new Matrix4();
    const q = new Quaternion();
    places.forEach((p, k) => {
      q.setFromEuler(new Euler(0, p.heading, 0));
      m.compose(new Vector3(p.x, 0, p.z), q, new Vector3(1, 1, 1));
      m.multiply(local);
      mesh.setMatrixAt(k, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [box, places]);
  return (
    <instancedMesh
      ref={ref}
      args={[geometry, undefined, places.length]}
      castShadow
      receiveShadow
    >
      <meshStandardMaterial color={box.color} roughness={0.8} />
    </instancedMesh>
  );
}
