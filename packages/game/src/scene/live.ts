// The snapshot the scene draws this render: the last two from the worker,
// blended (scene/interpolate.ts), refreshed once per render before any
// other useFrame runs. Components read it inside their own useFrame and
// apply the mappings in scene/visuals.ts; nothing re-renders React for it.
import type { EdgeMetrics, NodeMetrics, Snapshot } from "@uptown/sim";
import { useFrame } from "@react-three/fiber";
import { useRef, type RefObject } from "react";
import { useUi } from "../store";
import { blendFactor, blendSnapshots } from "./interpolate";

export interface Live {
  snapshot: Snapshot | null;
  /** The blended snapshot's nodes by id. */
  nodes: Map<string, NodeMetrics>;
  edges: readonly EdgeMetrics[];
  /**
   * Animation time, ms: wall time that runs only while the simulation
   * plays, so a paused scene holds still. Drives pulses and puffs.
   */
  timeMs: number;
  /** Wall seconds the animation advanced this render: 0 while paused. */
  dt: number;
}

/** Runs before the scene's other frame callbacks (lower priority first). */
const BEFORE_EVERYTHING = -1;

/** The live snapshot, kept current every render; read it in useFrame. */
export type LiveRef = RefObject<Live>;

/** The live snapshot, kept current every render. */
export function useLive(): LiveRef {
  const live = useRef<Live>({
    snapshot: null,
    nodes: new Map(),
    edges: [],
    timeMs: 0,
    dt: 0,
  });
  useFrame((_, wallDt) => {
    const now = performance.now();
    const s = useUi.getState();
    const latest = s.frame?.snapshot ?? null;
    const l = live.current;
    // A background tab resumes calmly: at most a tenth of a second a render.
    l.dt = s.frame?.playing === true ? Math.min(wallDt, 0.1) : 0;
    l.timeMs += l.dt * 1000;
    if (latest === null) {
      l.snapshot = null;
      l.nodes = new Map();
      l.edges = [];
      return;
    }
    const k = blendFactor(now, s.previousFrameAt, s.frameAt);
    const snapshot = blendSnapshots(
      s.previousFrame?.snapshot ?? null,
      latest,
      k,
    );
    if (snapshot === l.snapshot) return;
    l.snapshot = snapshot;
    l.nodes = new Map(snapshot.nodes.map((n) => [n.nodeId, n]));
    l.edges = snapshot.edges;
  }, BEFORE_EVERYTHING);
  return live;
}
