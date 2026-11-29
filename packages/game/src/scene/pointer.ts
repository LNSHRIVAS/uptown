// Where the pointer is on the data center floor: the canvas registers a
// probe (PointerProbe in DataCenterView) that turns a screen point into a
// point on the plan, so DOM code (dragging a card from the drawer) can ask
// which tile is under the pointer without reaching into three.js.
import type { PlanPoint } from "./layout";

type Probe = (clientX: number, clientY: number) => PlanPoint | null;

let probe: Probe | null = null;

/** Set by the canvas while it is mounted; null when it is gone. */
export function setFloorProbe(p: Probe | null): void {
  probe = p;
}

/** The plan point on the floor under a screen point, or null (no canvas, or off the canvas). */
export function floorPointAt(
  clientX: number,
  clientY: number,
): PlanPoint | null {
  return probe?.(clientX, clientY) ?? null;
}

type Project = (
  u: number,
  v: number,
  y: number,
) => { x: number; y: number } | null;

let project: Project | null = null;

/** Set by the canvas: a plan point (and height) to client pixels. */
export function setFloorProjector(p: Project | null): void {
  project = p;
}

/** Where a plan point shows on screen, in client pixels (dev scripts use it). */
export function screenOfPlan(
  u: number,
  v: number,
  y = 0,
): { x: number; y: number } | null {
  return project?.(u, v, y) ?? null;
}
