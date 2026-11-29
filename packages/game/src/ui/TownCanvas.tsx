import { OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";

/** The town, in 3D. Empty for now: Milestone 3 draws it from snapshots. */
export function TownCanvas() {
  return (
    <Canvas camera={{ position: [6, 6, 6], fov: 45 }}>
      <color attach="background" args={["#dfeee6"]} />
      <OrbitControls makeDefault />
    </Canvas>
  );
}
