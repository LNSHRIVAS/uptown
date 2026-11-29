// Scenario → scene layout: where the data center view puts each node, its
// instances and its cables, and how the camera fits them. Pure functions of
// the scenario's wiring (the worker's DataCenterMap) and the theme, so they
// are tested without a renderer. Nothing here reads the simulation's
// numbers: that would be game logic, and the view only draws (CLAUDE.md
// principle 1).
//
// Two frames:
// - The plan, (u, v) in world units: u grows downstream, v to the next row.
//   The isometric camera sees u as straight left to right on screen and v
//   as straight down, so a column of nodes lines up perpendicular to the
//   flow. A scenario "position" {x, y} is in plan steps: u = x × flow × √2,
//   v = y × row × √2 (theme.layout.cell, in floor grid cells).
// - The world, (x, y, z), y up: the plan turned 45° so the blocks and the
//   floor grid stay square to the world axes, as in any isometric game:
//   x = (u + v) / √2, z = (v − u) / √2. The floor and its grid are laid
//   along the plan, so a node sits on a grid corner and every cable runs
//   along a grid line.
import type { DataCenterMap, MapEdge } from "../worker-api";
import { kindStyle, theme as defaultTheme, type Theme } from "./theme";

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A point on the plan: u downstream, v to the next row, world units. */
export interface PlanPoint {
  readonly u: number;
  readonly v: number;
}

/** A grid cell (fractions allowed), as in a scenario's "position". */
export interface Cell {
  readonly x: number;
  readonly y: number;
}

export interface PlacedNode {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly cell: Cell;
  /** Centre of its footprint on the plan. */
  readonly u: number;
  readonly v: number;
  /** The same point in the world, on the ground. */
  readonly x: number;
  readonly z: number;
  /** Whether the scenario placed it or the automatic layout did. */
  readonly placedBy: "scenario" | "auto";
}

export interface Cable {
  readonly from: string;
  readonly to: string;
  readonly async: boolean;
  readonly filter: MapEdge["filter"];
  /** Polyline from the caller to the callee on the plan. */
  readonly plan: readonly PlanPoint[];
  /** The same polyline in the world, just above the floor. */
  readonly points: readonly Vec3[];
}

/** A rectangle on the plan. */
export interface PlanBounds {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

/** The floor: a rectangle on the plan, centred on a grid corner. */
export interface Floor {
  /** Its centre on the plan, a whole number of grid cells from the origin. */
  readonly centre: PlanPoint;
  /** Its size along u and along v, a whole number of grid cells each. */
  readonly width: number;
  readonly depth: number;
}

export interface SceneLayout {
  /** In the scenario's order. */
  readonly nodes: readonly PlacedNode[];
  /** In the scenario's order. */
  readonly cables: readonly Cable[];
  /** What the node centres span on the plan. */
  readonly bounds: PlanBounds;
  /** The floor: along the plan, past the nodes by the ground margin. */
  readonly floor: Floor;
}

/** Kinds the automatic layout puts in the rightmost column when nothing follows them. */
const DATA_STORE_KINDS: readonly string[] = ["database"];

const EPS = 1e-9;

/** Plan → world, on the ground. */
export function toWorld(p: PlanPoint, y = 0): Vec3 {
  return {
    x: (p.u + p.v) * Math.SQRT1_2,
    y,
    z: (p.v - p.u) * Math.SQRT1_2,
  };
}

/** World → plan (the height is dropped). */
export function toPlan(p: {
  readonly x: number;
  readonly z: number;
}): PlanPoint {
  return { u: (p.x - p.z) * Math.SQRT1_2, v: (p.x + p.z) * Math.SQRT1_2 };
}

/** Plan distance between two columns and between two rows. */
export function pitch(t: Theme = defaultTheme): { u: number; v: number } {
  return {
    u: t.layout.cell.flow * Math.SQRT2,
    v: t.layout.cell.row * Math.SQRT2,
  };
}

/**
 * Grid cells by topological depth: a node's column is the longest path to
 * it from a node nothing calls (the entries), so every cable runs left to
 * right; a data store that calls nothing moves to the last column. Within
 * a column nodes are ordered by the mean row of their callers (fewer
 * crossings), then by scenario order, and centred on row 0.
 */
export function autoCells(map: DataCenterMap): Map<string, Cell> {
  const ids = map.nodes.map((n) => n.id);
  const known = new Set(ids);
  const edges = map.edges.filter((e) => known.has(e.from) && known.has(e.to));
  const callers = new Map<string, string[]>(ids.map((id) => [id, []]));
  const callees = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) {
    callers.get(e.to)!.push(e.from);
    callees.get(e.from)!.push(e.to);
  }

  // Longest path by Kahn's algorithm. The sim's topologies are acyclic;
  // a node left on a cycle anyway stays in column 0.
  const depth = new Map<string, number>(ids.map((id) => [id, 0]));
  const pending = new Map(ids.map((id) => [id, callers.get(id)!.length]));
  const ready = ids.filter((id) => pending.get(id) === 0);
  while (ready.length > 0) {
    const id = ready.shift()!;
    for (const next of callees.get(id)!) {
      depth.set(next, Math.max(depth.get(next)!, depth.get(id)! + 1));
      const left = pending.get(next)! - 1;
      pending.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  const last = Math.max(0, ...depth.values());
  const kindOf = new Map(map.nodes.map((n) => [n.id, n.kind]));
  for (const id of ids) {
    if (
      DATA_STORE_KINDS.includes(kindOf.get(id)!) &&
      callees.get(id)!.length === 0 &&
      callers.get(id)!.length > 0
    ) {
      depth.set(id, last);
    }
  }

  const order = new Map(ids.map((id, i) => [id, i]));
  // Entries first in column 0, in the order the clients name them.
  const entryRank = new Map(map.entries.map((id, i) => [id, i]));
  const rank = (id: string) =>
    (entryRank.get(id) ?? map.entries.length) * ids.length + order.get(id)!;
  const cells = new Map<string, Cell>();
  for (let column = 0; column <= last; column++) {
    const here = ids.filter((id) => depth.get(id) === column);
    const barycentre = (id: string): number => {
      const rows = callers
        .get(id)!
        .map((c) => cells.get(c)?.y)
        .filter((y): y is number => y !== undefined);
      return rows.length === 0
        ? 0
        : rows.reduce((a, b) => a + b, 0) / rows.length;
    };
    const keyed = here.map((id) => ({ id, b: barycentre(id), r: rank(id) }));
    keyed.sort((a, b) => a.b - b.b || a.r - b.r);
    keyed.forEach(({ id }, i) =>
      cells.set(id, { x: column, y: i - (keyed.length - 1) / 2 }),
    );
  }
  return cells;
}

/**
 * Places every node (the scenario's position when it has one, else the
 * automatic layout's cell) and routes the cables between them, bus style:
 * a node calling several others sends one trunk to a riser just past its
 * column and branches off it; calls into one node meet on a riser just
 * before it.
 */
export function layoutScene(
  map: DataCenterMap,
  t: Theme = defaultTheme,
): SceneLayout {
  const auto = autoCells(map);
  const step = pitch(t);
  const nodes = map.nodes.map((n): PlacedNode => {
    const cell = n.position ?? auto.get(n.id)!;
    const plan = { u: cell.x * step.u, v: cell.y * step.v };
    const world = toWorld(plan);
    return {
      id: n.id,
      kind: n.kind,
      name: n.name,
      cell: { x: cell.x, y: cell.y },
      u: plan.u,
      v: plan.v,
      x: world.x,
      z: world.z,
      placedBy: n.position === null ? "auto" : "scenario",
    };
  });
  const at = new Map(nodes.map((n) => [n.id, n]));
  const edges = map.edges.filter((e) => at.has(e.from) && at.has(e.to));

  // How many distinct nodes each node calls: more than one is a fan-out.
  const callees = new Map<string, Set<string>>();
  for (const e of edges) {
    if (!callees.has(e.from)) callees.set(e.from, new Set());
    callees.get(e.from)!.add(e.to);
  }
  // Cables joining the same two nodes (e.g. one per request type) sit side
  // by side instead of on top of each other.
  const pairKey = (e: MapEdge) => `${e.from}\u0000${e.to}`;
  const pairCount = new Map<string, number>();
  for (const e of edges) {
    pairCount.set(pairKey(e), (pairCount.get(pairKey(e)) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();
  const cables = edges.map((e): Cable => {
    const a = at.get(e.from)!;
    const b = at.get(e.to)!;
    const key = pairKey(e);
    const k = pairSeen.get(key) ?? 0;
    pairSeen.set(key, k + 1);
    const offset = (k - (pairCount.get(key)! - 1) / 2) * t.cable.parallelGap;
    const fanOut = callees.get(e.from)!.size > 1;
    const riser = fanOut ? a.u + step.u / 2 : b.u - step.u / 2;
    const plan = cableRoute(a, b, riser, offset);
    return {
      from: e.from,
      to: e.to,
      async: e.mode === "async",
      filter: e.filter,
      plan,
      points: plan.map((p) => toWorld(p, t.cable.height)),
    };
  });

  const bounds = planBoundsOf(nodes);
  // Snapped to whole cells, so the grid's lines (drawn from the floor's
  // centre) pass through the nodes.
  const cell = t.grid.cellSize;
  const snap = (x: number) => Math.round(x / cell) * cell;
  const cells = (x: number) => 2 * Math.ceil(x / 2 / cell) * cell;
  const m = t.layout.groundMargin;
  return {
    nodes,
    cables,
    bounds,
    floor: {
      centre: {
        u: snap((bounds.minU + bounds.maxU) / 2),
        v: snap((bounds.minV + bounds.maxV) / 2),
      },
      width: cells(bounds.maxU - bounds.minU + 2 * m + 2 * cell),
      depth: cells(bounds.maxV - bounds.minV + 2 * m + 2 * cell),
    },
  };
}

/**
 * A cable on the plan: along the caller's row to the riser at u = `riser`,
 * along the riser to the callee's row, then along that row into the
 * callee. Two nodes on one row get a straight cable, and so do two in one
 * column. `offset` shifts a parallel cable sideways.
 */
export function cableRoute(
  from: PlanPoint,
  to: PlanPoint,
  riser: number,
  offset = 0,
): PlanPoint[] {
  if (Math.abs(from.v - to.v) < EPS) {
    return [
      { u: from.u, v: from.v + offset },
      { u: to.u, v: to.v + offset },
    ];
  }
  if (Math.abs(from.u - to.u) < EPS) {
    return [
      { u: from.u + offset, v: from.v },
      { u: to.u + offset, v: to.v },
    ];
  }
  const r = riser + offset;
  return [
    { u: from.u, v: from.v + offset },
    { u: r, v: from.v + offset },
    { u: r, v: to.v + offset },
    { u: to.u, v: to.v + offset },
  ].filter(
    (p, i, all) =>
      i === 0 ||
      Math.abs(p.u - all[i - 1]!.u) > EPS ||
      Math.abs(p.v - all[i - 1]!.v) > EPS,
  );
}

/**
 * How many times cables cross each other on the plan: two segments of
 * different cables meeting at a point inside both. Cables sharing a trunk
 * (collinear) or branching off one (an end on the other) do not cross.
 */
export function countCrossings(cables: readonly Cable[]): number {
  const segments = cables.map((c) =>
    c.plan.slice(1).map((p, i) => [c.plan[i]!, p] as const),
  );
  let crossings = 0;
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      for (const [a, b] of segments[i]!) {
        for (const [c, d] of segments[j]!) {
          if (properlyCross(a, b, c, d)) crossings++;
        }
      }
    }
  }
  return crossings;
}

function orientation(a: PlanPoint, b: PlanPoint, c: PlanPoint): number {
  const cross = (b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u);
  return Math.abs(cross) < 1e-6 ? 0 : Math.sign(cross);
}

function properlyCross(
  a: PlanPoint,
  b: PlanPoint,
  c: PlanPoint,
  d: PlanPoint,
): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function planBoundsOf(nodes: readonly PlacedNode[]): PlanBounds {
  if (nodes.length === 0) return { minU: 0, maxU: 0, minV: 0, maxV: 0 };
  const us = nodes.map((n) => n.u);
  const vs = nodes.map((n) => n.v);
  return {
    minU: Math.min(...us),
    maxU: Math.max(...us),
    minV: Math.min(...vs),
    maxV: Math.max(...vs),
  };
}

/** A node's instances as the scene draws them. */
export interface Units {
  /** Centre of each drawn unit, relative to the node's footprint centre. */
  readonly offsets: readonly Vec3[];
  /** One unit's [width, height, depth]. */
  readonly size: readonly [number, number, number];
  /** Height of the top of the highest unit. */
  readonly top: number;
  /** The instance count to show as "×N" when not every unit is drawn, else null. */
  readonly badge: number | null;
  /** No instances: one unit drawn as an empty placeholder. */
  readonly ghost: boolean;
}

/**
 * Lays out a node's instances: side by side along z or stacked up,
 * depending on its kind, at most the theme's maxUnitsShown of them, and a
 * "×N" badge when there are more. A node with no instances shows one
 * ghost unit.
 */
export function instanceUnits(
  kind: string,
  instances: number,
  t: Theme = defaultTheme,
): Units {
  const style = kindStyle(kind, t);
  const [w, h, d] = style.unit;
  const cap = t.layout.maxUnitsShown;
  const shown = Math.max(1, Math.min(Math.floor(instances), cap));
  const offsets: Vec3[] = [];
  for (let i = 0; i < shown; i++) {
    offsets.push(
      style.stacking === "side"
        ? { x: 0, y: h / 2, z: (i - (shown - 1) / 2) * (d + style.gap) }
        : { x: 0, y: h / 2 + i * (h + style.gap), z: 0 },
    );
  }
  return {
    offsets,
    size: [w, h, d],
    top: style.stacking === "side" ? h : shown * h + (shown - 1) * style.gap,
    badge: instances > cap ? instances : null,
    ghost: instances < 1,
  };
}

/**
 * The isometric view direction, from the target towards the camera: 45°
 * around and 35.26° up (arctan 1/√2). It sees the plan's u as screen right
 * and v as screen down.
 */
export const ISO_DIRECTION: Vec3 = (() => {
  const s = 1 / Math.sqrt(3);
  return { x: s, y: s, z: s };
})();

/**
 * Where a world point lands on screen relative to the camera target, in
 * world units at zoom 1: right and down. Right is the plan's u exactly.
 */
export function screenOffset(p: Vec3): { right: number; down: number } {
  return {
    right: (p.x - p.z) * Math.SQRT1_2,
    down: ((p.x + p.z) / 2 - p.y) * Math.sqrt(2 / 3),
  };
}

/** The camera's target and zoom (pixels per world unit). */
export interface View {
  readonly target: Vec3;
  readonly zoom: number;
}

/**
 * Zoom to fit: the target and zoom that frame every node, its blocks (the
 * theme's fitNodeRadius around its centre, up to fitHeight) and labels,
 * centred in the viewport with fitPaddingPx clear on every side, within
 * the zoom range.
 */
export function fitView(
  nodes: readonly PlacedNode[],
  viewport: { readonly width: number; readonly height: number },
  t: Theme = defaultTheme,
): View {
  if (nodes.length === 0) {
    return { target: { x: 0, y: 0, z: 0 }, zoom: t.camera.maxZoom };
  }
  const r = t.camera.fitNodeRadius;
  const rights: number[] = [];
  const downs: number[] = [];
  for (const n of nodes) {
    for (const du of [-r, r])
      for (const dv of [-r, r])
        for (const y of [0, t.camera.fitHeight]) {
          const s = screenOffset(toWorld({ u: n.u + du, v: n.v + dv }, y));
          rights.push(s.right);
          downs.push(s.down);
        }
  }
  const [minR, maxR] = [Math.min(...rights), Math.max(...rights)];
  const [minD, maxD] = [Math.min(...downs), Math.max(...downs)];
  const pad = t.camera.fitPaddingPx;
  const zoom = clamp(
    Math.min(
      (viewport.width - 2 * pad) / Math.max(maxR - minR, EPS),
      (viewport.height - 2 * pad) / Math.max(maxD - minD, EPS),
    ),
    t.camera.minZoom,
    t.camera.maxZoom,
  );
  // The ground point at the middle of that box: right = u, down = v / √3.
  const centre = toWorld({
    u: (minR + maxR) / 2,
    v: ((minD + maxD) / 2) * Math.sqrt(3),
  });
  return { target: centre, zoom };
}

/**
 * Keeps the camera's target over the nodes: within their plan bounds plus
 * the theme's pan margin. Takes and returns a point on the ground.
 */
export function clampTarget(
  target: { readonly x: number; readonly z: number },
  bounds: PlanBounds,
  t: Theme = defaultTheme,
): { x: number; z: number } {
  const m = t.camera.panMargin;
  const p = toPlan(target);
  const w = toWorld({
    u: clamp(p.u, bounds.minU - m, bounds.maxU + m),
    v: clamp(p.v, bounds.minV - m, bounds.maxV + m),
  });
  return { x: w.x, z: w.z };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
