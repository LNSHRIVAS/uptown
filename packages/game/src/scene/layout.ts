// Scenario → scene layout: where the data center view puts each node, its
// instances and its cables, and how the camera fits them. Pure functions of
// the scenario's wiring (the worker's DataCenterMap) and the theme, so they
// are tested without a renderer. Nothing here reads the simulation's
// numbers: that would be game logic, and the view only draws (CLAUDE.md
// principle 1).
//
// Two frames:
// - The plan, (u, v) in world units: u grows downstream, v to the next row.
//   A scenario "position" {x, y} is in plan steps: u = x × flow × cell,
//   v = y × row × cell (theme.layout.cell, in floor tiles).
// - The world, (x, y, z), y up. The plan lies along the world's axes
//   (x = u, z = v), as the town's tile grid does, and the camera looks
//   along the town's own isometric direction (theme.camera.direction), so
//   the room reads as a diorama: a diamond floor seen from a corner, the
//   flow running down to the right and the rows down to the left. A node
//   sits on a tile corner and every cable runs along tile edges.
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

/** Plan → world, on the ground: the plan lies along the world's axes. */
export function toWorld(p: PlanPoint, y = 0): Vec3 {
  return { x: p.u, y, z: p.v };
}

/** World → plan (the height is dropped). */
export function toPlan(p: {
  readonly x: number;
  readonly z: number;
}): PlanPoint {
  return { u: p.x, v: p.z };
}

/** Plan distance between two columns and between two rows. */
export function pitch(t: Theme = defaultTheme): { u: number; v: number } {
  return {
    u: t.layout.cell.flow * t.grid.cellSize,
    v: t.layout.cell.row * t.grid.cellSize,
  };
}

/** A plan point to a grid cell (fractions allowed), the inverse of a position. */
export function cellOf(p: PlanPoint, t: Theme = defaultTheme): Cell {
  const step = pitch(t);
  return { x: p.u / step.u, y: p.v / step.v };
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
  options: { readonly floor?: Floor } = {},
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

  // With a given floor (the build room), the camera may pan over all of it.
  const bounds = options.floor
    ? floorBounds(options.floor)
    : planBoundsOf(nodes);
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
    floor: options.floor ?? {
      centre: {
        u: snap((bounds.minU + bounds.maxU) / 2),
        v: snap((bounds.minV + bounds.maxV) / 2),
      },
      // At least the theme's smallest room, so a short chain still
      // stands in a room rather than on a strip.
      width: Math.max(
        cells(bounds.maxU - bounds.minU + 2 * m + 2 * cell),
        t.layout.minFloorTiles.u * cell,
      ),
      depth: Math.max(
        cells(bounds.maxV - bounds.minV + 2 * m + 2 * cell),
        t.layout.minFloorTiles.v * cell,
      ),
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

function floorBounds(f: Floor): PlanBounds {
  return {
    minU: f.centre.u - f.width / 2,
    maxU: f.centre.u + f.width / 2,
    minV: f.centre.v - f.depth / 2,
    maxV: f.centre.v + f.depth / 2,
  };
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
 * The view direction, from the target towards the camera: the town's own
 * (theme.camera.direction, normalised), so the room is seen at the same
 * angle as the town round it.
 */
export function viewDirection(t: Theme = defaultTheme): Vec3 {
  const [x, y, z] = t.camera.direction;
  const n = Math.hypot(x, y, z);
  return { x: x / n, y: y / n, z: z / n };
}

/** The camera's screen axes in the world: right, and up (y up, no roll). */
function screenAxes(t: Theme): { right: Vec3; up: Vec3 } {
  const d = viewDirection(t);
  // right = forward × world up, forward = −d.
  const rn = Math.hypot(d.z, d.x);
  const right = { x: d.z / rn, y: 0, z: -d.x / rn };
  // up = right × forward.
  const up = {
    x: -(right.y * d.z - right.z * d.y),
    y: -(right.z * d.x - right.x * d.z),
    z: -(right.x * d.y - right.y * d.x),
  };
  return { right, up };
}

/** The view direction of the default theme. */
export const ISO_DIRECTION: Vec3 = viewDirection();

/**
 * Where a world point lands on screen relative to the camera target, in
 * world units at zoom 1: right and down.
 */
export function screenOffset(
  p: Vec3,
  t: Theme = defaultTheme,
): { right: number; down: number } {
  const { right, up } = screenAxes(t);
  return {
    right: p.x * right.x + p.y * right.y + p.z * right.z,
    down: -(p.x * up.x + p.y * up.y + p.z * up.z),
  };
}

/** The point on the ground that shows at (right, down) from the target. */
export function groundAt(
  right: number,
  down: number,
  t: Theme = defaultTheme,
): Vec3 {
  const { right: r, up: u } = screenAxes(t);
  // x r.x + z r.z = right; x u.x + z u.z = −down.
  const det = r.x * u.z - r.z * u.x;
  return {
    x: (right * u.z - r.z * -down) / det,
    y: 0,
    z: (r.x * -down - u.x * right) / det,
  };
}

/** The camera's target and zoom (pixels per world unit). */
export interface View {
  readonly target: Vec3;
  readonly zoom: number;
}

/** Pixels along each edge of the canvas covered by panels, the HUD or buttons. */
export interface Insets {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export const NO_INSETS: Insets = { left: 0, right: 0, top: 0, bottom: 0 };

/** A rectangle on screen, in pixels from the canvas's top left. */
export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * What the floating UI covers along each edge of the canvas: each rect
 * (a panel, the HUD, a button) is charged to the edge it sits against
 * that costs the least space (a tall panel on the right takes width, the
 * HUD along the top takes height). A rect in the middle, against no edge,
 * is ignored. Each edge keeps the largest inset charged to it.
 */
export function insetsFrom(
  viewport: { readonly width: number; readonly height: number },
  rects: readonly ScreenRect[],
): Insets {
  const { width: w, height: h } = viewport;
  const out = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const r of rects) {
    if (r.right <= 0 || r.bottom <= 0 || r.left >= w || r.top >= h) continue;
    const cuts: [keyof Insets, number, number][] = [];
    if (r.left < w / 3) cuts.push(["left", r.right, r.right * h]);
    if (r.right > (2 * w) / 3)
      cuts.push(["right", w - r.left, (w - r.left) * h]);
    if (r.top < h / 3) cuts.push(["top", r.bottom, r.bottom * w]);
    if (r.bottom > (2 * h) / 3)
      cuts.push(["bottom", h - r.top, (h - r.top) * w]);
    if (cuts.length === 0) continue;
    cuts.sort((a, b) => a[2] - b[2]);
    const [side, inset] = cuts[0]!;
    out[side] = Math.max(
      out[side],
      Math.min(inset, side === "left" || side === "right" ? w : h),
    );
  }
  return out;
}

/**
 * The zoom that fits the nodes (each with fitNodeRadius round it, up to
 * fitHeight) in the part of the viewport the floating UI leaves free
 * (`insets`), with the padding clear, and the camera target that centres
 * them in that free part. With a `floor`, the whole room round it too
 * (its walls and plinth), so the room shows as a room.
 */
export function fitView(
  nodes: readonly PlacedNode[],
  viewport: { readonly width: number; readonly height: number },
  t: Theme = defaultTheme,
  insets: Insets = NO_INSETS,
  floor?: Floor,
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
          const s = screenOffset(toWorld({ u: n.u + du, v: n.v + dv }, y), t);
          rights.push(s.right);
          downs.push(s.down);
        }
  }
  if (floor !== undefined) {
    // The walls stand along the back two sides (−u and −v).
    const w = floor.width / 2;
    const d = floor.depth / 2;
    const wt = t.room.wallThickness;
    for (const du of [-w - wt, w])
      for (const dv of [-d - wt, d])
        for (const y of [-t.room.plinth, t.room.wallHeight]) {
          const s = screenOffset(
            toWorld({ u: floor.centre.u + du, v: floor.centre.v + dv }, y),
            t,
          );
          rights.push(s.right);
          downs.push(s.down);
        }
  }
  const [minR, maxR] = [Math.min(...rights), Math.max(...rights)];
  const [minD, maxD] = [Math.min(...downs), Math.max(...downs)];
  const pad = t.camera.fitPaddingPx;
  // The free part of the viewport (never less than a sliver).
  const freeW = Math.max(viewport.width - insets.left - insets.right, 4 * pad);
  const freeH = Math.max(viewport.height - insets.top - insets.bottom, 4 * pad);
  const zoom = clamp(
    Math.min(
      (freeW - 2 * pad) / Math.max(maxR - minR, EPS),
      (freeH - 2 * pad) / Math.max(maxD - minD, EPS),
    ),
    t.camera.minZoom,
    t.camera.maxZoom,
  );
  // The free part's middle, in pixels from the viewport's middle: the
  // camera aims that far the other way from the nodes' middle.
  const dx = (insets.left - insets.right) / 2;
  const dy = (insets.top - insets.bottom) / 2;
  const right = (minR + maxR) / 2 - dx / zoom;
  const down = (minD + maxD) / 2 - dy / zoom;
  return { target: groundAt(right, down, t), zoom };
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

/** One floor tile: its centre relative to the floor's centre, and its colour. */
export interface FloorTile {
  readonly x: number;
  readonly z: number;
  readonly color: string;
}

/**
 * The floor's tiles, one per grid cell over a floor `width` × `depth`
 * (whole cells, centred on a tile corner): a checker of the theme's two
 * tile colours, each a little lighter or darker by a fixed hash of its
 * cell, so the floor reads as laid by hand and looks the same every time.
 */
export function floorTiles(
  width: number,
  depth: number,
  t: Theme = defaultTheme,
): FloorTile[] {
  const cell = t.grid.cellSize;
  const nu = Math.max(1, Math.round(width / cell));
  const nv = Math.max(1, Math.round(depth / cell));
  const tiles: FloorTile[] = [];
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const base = (i + j) % 2 === 0 ? t.room.tileA : t.room.tileB;
      const jitter = (hash2(i, j) * 2 - 1) * t.room.tileJitter;
      tiles.push({
        x: -width / 2 + cell * (i + 0.5),
        z: -depth / 2 + cell * (j + 0.5),
        color: shade(base, jitter),
      });
    }
  }
  return tiles;
}

/** A fixed hash of two integers to [0, 1). */
function hash2(i: number, j: number): number {
  let h = Math.imul(i * 374761393 + j * 668265263, 1274126177);
  h ^= h >>> 13;
  h = Math.imul(h, 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A "#rrggbb" colour lightened (k > 0) or darkened (k < 0) by k of the way. */
function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const channel = (c: number) =>
    Math.round(k >= 0 ? c + (255 - c) * k : c * (1 + k));
  const r = channel((n >> 16) & 255);
  const g = channel((n >> 8) & 255);
  const b = channel(n & 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

/**
 * Euler angles (x, then y, order "YXZ") that turn a flat disc (facing +z)
 * to face the camera along the view direction: for halos and glows.
 */
export function facingCamera(t: Theme = defaultTheme): {
  readonly x: number;
  readonly y: number;
} {
  const d = viewDirection(t);
  return { x: -Math.asin(d.y), y: Math.atan2(d.x, d.z) };
}

/**
 * A node's box in the world, relative to its footprint centre: its drawn
 * units (instanceUnits) and the label above them. What a tooltip must not
 * cover.
 */
export function nodeExtent(
  kind: string,
  instances: number,
  t: Theme = defaultTheme,
): { readonly min: Vec3; readonly max: Vec3 } {
  const units = instanceUnits(kind, instances, t);
  const [w, h, d] = units.size;
  const xs = units.offsets.flatMap((o) => [o.x - w / 2, o.x + w / 2]);
  const ys = units.offsets.flatMap((o) => [o.y - h / 2, o.y + h / 2]);
  const zs = units.offsets.flatMap((o) => [o.z - d / 2, o.z + d / 2]);
  return {
    min: { x: Math.min(...xs), y: Math.min(0, ...ys), z: Math.min(...zs) },
    max: {
      x: Math.max(...xs),
      y: Math.max(...ys, units.top + t.label.lift),
      z: Math.max(...zs),
    },
  };
}

/** Where a tooltip goes, in pixels from the canvas's top left. */
export interface TooltipPlacement {
  readonly left: number;
  readonly top: number;
  readonly side: "right" | "left" | "above" | "below";
}

/**
 * Places a tooltip of size `tip` beside the node's box on screen, never
 * over it: to its right if it fits in the viewport, else to its left,
 * else above, else below, `gap` pixels clear of the box, and kept inside
 * the viewport along the other axis.
 */
export function tooltipPlacement(
  node: ScreenRect,
  tip: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  gap = 12,
): TooltipPlacement {
  const edge = 4;
  const clampTo = (v: number, size: number, room: number) =>
    Math.max(edge, Math.min(v, room - size - edge));
  const midY = (node.top + node.bottom) / 2 - tip.height / 2;
  const midX = (node.left + node.right) / 2 - tip.width / 2;
  if (node.right + gap + tip.width <= viewport.width - edge) {
    return {
      left: node.right + gap,
      top: clampTo(midY, tip.height, viewport.height),
      side: "right",
    };
  }
  if (node.left - gap - tip.width >= edge) {
    return {
      left: node.left - gap - tip.width,
      top: clampTo(midY, tip.height, viewport.height),
      side: "left",
    };
  }
  if (node.top - gap - tip.height >= edge) {
    return {
      left: clampTo(midX, tip.width, viewport.width),
      top: node.top - gap - tip.height,
      side: "above",
    };
  }
  return {
    left: clampTo(midX, tip.width, viewport.width),
    top: node.bottom + gap,
    side: "below",
  };
}
