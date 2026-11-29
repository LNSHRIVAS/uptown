// The zoom between the town and the data center inside it: pure easing
// and interpolation (tested), plus one shared, render-only progress value
// the camera rig writes and the building reads (how far its roof lifts).
import { townTheme as defaultTheme, type TownTheme } from "./townTheme";

/** Ease in and out (cubic): 0 → 0, 1 → 1, slow at both ends. */
export function easeInOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

export interface CameraPose {
  readonly x: number;
  readonly z: number;
  readonly zoom: number;
}

/**
 * The camera between two poses at eased progress k. The zoom interpolates
 * geometrically, so the zoom-in feels even (each step the same factor).
 */
export function poseAt(a: CameraPose, b: CameraPose, k: number): CameraPose {
  return {
    x: a.x + (b.x - a.x) * k,
    z: a.z + (b.z - a.z) * k,
    zoom: a.zoom * (b.zoom / a.zoom) ** k,
  };
}

/** How far the data center's roof has lifted, 0–1, at zoom progress k (0 town, 1 inside). */
export function roofLift(k: number, t: TownTheme = defaultTheme): number {
  const from = t.camera.roofLiftFrom;
  return easeInOut((k - from) / (1 - from));
}

/** Zoom progress into the data center, 0 (town) to 1 (inside): render state only. */
export const zoomProgress = { current: 0 };
