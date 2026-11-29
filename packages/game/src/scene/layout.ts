// Scenario → scene layout: where the data center view puts each node, its
// instances and its cables. Pure functions of the scenario's wiring (the
// worker's DataCenterMap) and the theme, so they are tested without a
// renderer. Nothing here reads the simulation's numbers: that would be game
// logic, and the view only draws (CLAUDE.md principle 1).
//
// World axes: x grows downstream (entry on the left of the view, data
// stores on the right), z grows towards the viewer (the next row), y is up.
// A scenario "position" {x, y} is in grid cells: world x = x × cell.x,
// world z = y × cell.z.
import type { DataCenterMap, MapEdge } from "../worker-api";
import { kindStyle, theme as defaultTheme, type Theme } from "./theme";

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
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
  /** Centre of its footprint on the ground. */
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
  /** Polyline from the caller to the callee, along the floor. */
  readonly points: readonly Vec3[];
}

/** The rectangle the node centres span, on the ground. */
export interface Bounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface SceneLayout {
  /** In the scenario's order. */
  readonly nodes: readonly PlacedNode[];
  /** In the scenario's order. */
  readonly cables: readonly Cable[];
  readonly bounds: Bounds;
  /** The ground plane: the bounds plus the theme's margin. */
  readonly ground: Bounds;
}

/** Kinds the automatic layout puts in the rightmost column when nothing follows them. */
const DATA_STORE_KINDS: readonly string[] = ["database"];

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
 * automatic layout's cell) and routes the cables between them.
 */
export function layoutScene(
  map: DataCenterMap,
  t: Theme = defaultTheme,
): SceneLayout {
  const auto = autoCells(map);
  const nodes = map.nodes.map((n): PlacedNode => {
    const cell = n.position ?? auto.get(n.id)!;
    return {
      id: n.id,
      kind: n.kind,
      name: n.name,
      cell: { x: cell.x, y: cell.y },
      x: cell.x * t.layout.cell.x,
      z: cell.y * t.layout.cell.z,
      placedBy: n.position === null ? "auto" : "scenario",
    };
  });
  const at = new Map(nodes.map((n) => [n.id, n]));

  // Cables joining the same two nodes (e.g. one per request type) sit side
  // by side instead of on top of each other.
  const pairKey = (e: MapEdge) => [e.from, e.to].sort().join("\u0000");
  const pairCount = new Map<string, number>();
  for (const e of map.edges) {
    pairCount.set(pairKey(e), (pairCount.get(pairKey(e)) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();
  const cables = map.edges.flatMap((e): Cable[] => {
    const a = at.get(e.from);
    const b = at.get(e.to);
    if (a === undefined || b === undefined) return [];
    const key = pairKey(e);
    const k = pairSeen.get(key) ?? 0;
    pairSeen.set(key, k + 1);
    const offset = (k - (pairCount.get(key)! - 1) / 2) * t.cable.parallelGap;
    return [
      {
        from: e.from,
        to: e.to,
        async: e.mode === "async",
        filter: e.filter,
        points: cableRoute(a, b, t.cable.height, offset),
      },
    ];
  });

  const bounds = boundsOf(nodes);
  const m = t.layout.groundMargin;
  return {
    nodes,
    cables,
    bounds,
    ground: {
      minX: bounds.minX - m,
      maxX: bounds.maxX + m,
      minZ: bounds.minZ - m,
      maxZ: bounds.maxZ + m,
    },
  };
}

/**
 * A cable along the floor like a cable tray: out of the caller along x, a
 * turn at the midpoint between the two columns, then along z and into the
 * callee. Two nodes on one row or one column get a straight cable.
 * `offset` shifts a parallel cable sideways.
 */
export function cableRoute(
  from: { readonly x: number; readonly z: number },
  to: { readonly x: number; readonly z: number },
  height: number,
  offset = 0,
): Vec3[] {
  const sameRow = Math.abs(from.z - to.z) < 1e-9;
  const sameColumn = Math.abs(from.x - to.x) < 1e-9;
  if (sameRow || sameColumn) {
    const dx = sameRow ? 0 : offset;
    const dz = sameRow ? offset : 0;
    return [
      { x: from.x + dx, y: height, z: from.z + dz },
      { x: to.x + dx, y: height, z: to.z + dz },
    ];
  }
  const mid = (from.x + to.x) / 2 + offset;
  return [
    { x: from.x, y: height, z: from.z + offset },
    { x: mid, y: height, z: from.z + offset },
    { x: mid, y: height, z: to.z + offset },
    { x: to.x, y: height, z: to.z + offset },
  ];
}

function boundsOf(nodes: readonly PlacedNode[]): Bounds {
  if (nodes.length === 0) return { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  const xs = nodes.map((n) => n.x);
  const zs = nodes.map((n) => n.z);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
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
 * around and 35.26° up (arctan 1/√2), so x runs down-right on screen and z
 * down-left.
 */
export const ISO_DIRECTION: Vec3 = (() => {
  const s = 1 / Math.sqrt(3);
  return { x: s, y: s, z: s };
})();

/** Screen axes of the isometric camera, in world space. */
const SCREEN_RIGHT: Vec3 = { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 };
const SCREEN_UP: Vec3 = (() => {
  const s = 1 / Math.sqrt(6);
  return { x: -s, y: 2 * s, z: -s };
})();

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * The orthographic zoom (pixels per world unit) at which the ground's
 * bounds, up to the theme's fitHeight, fill a viewport of this size,
 * less the fit padding, clamped to the zoom range.
 */
export function fitZoom(
  ground: Bounds,
  viewport: { readonly width: number; readonly height: number },
  t: Theme = defaultTheme,
): number {
  const corners: Vec3[] = [];
  for (const x of [ground.minX, ground.maxX])
    for (const z of [ground.minZ, ground.maxZ])
      for (const y of [0, t.camera.fitHeight]) corners.push({ x, y, z });
  const across = corners.map((c) => dot(c, SCREEN_RIGHT));
  const up = corners.map((c) => dot(c, SCREEN_UP));
  const width = Math.max(...across) - Math.min(...across);
  const height = Math.max(...up) - Math.min(...up);
  const room = 1 - t.camera.fitPadding;
  const zoom = Math.min(
    (viewport.width * room) / Math.max(width, 1e-9),
    (viewport.height * room) / Math.max(height, 1e-9),
  );
  return clamp(zoom, t.camera.minZoom, t.camera.maxZoom);
}

/** The centre of the bounds, on the ground: where the camera first looks. */
export function boundsCentre(b: Bounds): Vec3 {
  return { x: (b.minX + b.maxX) / 2, y: 0, z: (b.minZ + b.maxZ) / 2 };
}

/**
 * Keeps the camera's target over the data center: within the node bounds
 * plus the theme's pan margin.
 */
export function clampTarget(
  target: { readonly x: number; readonly z: number },
  bounds: Bounds,
  t: Theme = defaultTheme,
): { x: number; z: number } {
  const m = t.camera.panMargin;
  return {
    x: clamp(target.x, bounds.minX - m, bounds.maxX + m),
    z: clamp(target.z, bounds.minZ - m, bounds.maxZ + m),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
