// Build mode's edits: what the player does to a design, as pure functions
// over plain data (worker-api's Design), with an undo/redo history. The
// worker checks and runs each result; these only keep a design well
// formed (unique ids, one cable per pair, the door only as a caller) and
// say in plain words why an edit cannot be made. Poor choices are allowed.
import type { DataCenterMap } from "../../worker-api";
import {
  DOOR,
  type Design,
  type DesignCable,
  type DesignPiece,
  type Size,
} from "../../worker-api";

/** A tile corner on the build room's floor: u downstream, v across. */
export interface Tile {
  readonly u: number;
  readonly v: number;
}

/**
 * The build room, in floor tiles. The door stands in the back-left wall
 * (u = minU) at DOOR_TILE. The room is sized to what stands in it
 * (buildRoom): small when empty, so the pieces read big, and growing as
 * the player places pieces near its edges, always leaving room for one
 * more piece beyond the furthest, up to `largest`.
 */
export const BUILD_ROOM = {
  /** The wall with the door. */
  minU: -1,
  /** Pieces keep this many tiles from the floor's edges. */
  margin: 1,
  /** Pieces keep at least this many tiles apart (and from the door). */
  spacing: 2,
  /** Tiles of floor beyond the furthest piece on each open side. */
  grow: 3,
  /** The empty room: u from minU to maxU, v from −halfV to halfV. */
  smallest: { maxU: 7, halfV: 3 },
  /** The room never grows past this. */
  largest: { maxU: 15, halfV: 7 },
} as const;

/** A build room's floor, in tiles: from its back corner (minU, minV) to its front one. */
export interface Room {
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
}

/**
 * The room for a design: the smallest room, grown to leave `grow` tiles
 * beyond its pieces (but for `ignore`, a piece being moved), within the
 * largest.
 */
export function buildRoom(design: Design | null, ignore?: string): Room {
  const { minU, grow, smallest, largest } = BUILD_ROOM;
  let maxU: number = smallest.maxU;
  let minV: number = -smallest.halfV;
  let maxV: number = smallest.halfV;
  for (const p of design?.pieces ?? []) {
    if (p.id === ignore) continue;
    maxU = Math.max(maxU, p.tile.u + grow);
    minV = Math.min(minV, p.tile.v - grow);
    maxV = Math.max(maxV, p.tile.v + grow);
  }
  return {
    minU,
    maxU: Math.min(maxU, largest.maxU),
    minV: Math.max(minV, -largest.halfV),
    maxV: Math.min(maxV, largest.halfV),
  };
}

/** Where the door's cables start: the tile corner just inside the door. */
export const DOOR_TILE: Tile = { u: 0, v: 0 };

/** Short ids by component, as the shipped scenarios name them. */
const ID_BASE: Readonly<Record<string, string>> = {
  server: "app",
  database: "db",
  cache: "cache",
  "load-balancer": "lb",
  cdn: "cdn",
  queue: "queue",
};

/** A new piece's id: its kind's short name, numbered from 2 when taken. */
export function nextId(design: Design, kind: string): string {
  const base = ID_BASE[kind] ?? kind;
  const taken = new Set(design.pieces.map((p) => p.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}${n}`)) return `${base}${n}`;
}

/** Whether a tile is on a room's floor, inside the margin. */
export function onFloor(tile: Tile, room: Room): boolean {
  const m = BUILD_ROOM.margin;
  return (
    tile.u >= room.minU + m &&
    tile.u <= room.maxU - m &&
    tile.v >= room.minV + m &&
    tile.v <= room.maxV - m
  );
}

/** Whether a piece may stand at a tile: on the floor, clear of the door and the other pieces. */
export function isFree(design: Design, tile: Tile, ignore?: string): boolean {
  if (!onFloor(tile, buildRoom(design, ignore))) return false;
  const near = (t: Tile) =>
    Math.max(Math.abs(t.u - tile.u), Math.abs(t.v - tile.v)) <
    BUILD_ROOM.spacing;
  if (near(DOOR_TILE)) return false;
  return design.pieces.every((p) => p.id === ignore || !near(p.tile));
}

/**
 * The free tile nearest to `tile` (by distance, then u, then v), or null
 * when the floor is full. `tile` is rounded to a corner first.
 */
export function nearestFree(
  design: Design,
  tile: Tile,
  ignore?: string,
): Tile | null {
  const at = { u: Math.round(tile.u), v: Math.round(tile.v) };
  let best: Tile | null = null;
  let bestD = Infinity;
  const room = buildRoom(design, ignore);
  for (let u = room.minU; u <= room.maxU; u++) {
    for (let v = room.minV; v <= room.maxV; v++) {
      const t = { u, v };
      if (!isFree(design, t, ignore)) continue;
      const d = (u - at.u) ** 2 + (v - at.v) ** 2;
      if (d < bestD) {
        best = t;
        bestD = d;
      }
    }
  }
  return best;
}

/** An edit that worked, or why it could not be made. */
export type EditResult =
  | { readonly ok: true; readonly design: Design; readonly id?: string }
  | { readonly ok: false; readonly reason: string };

const ok = (design: Design, id?: string): EditResult =>
  id === undefined ? { ok: true, design } : { ok: true, design, id };
const no = (reason: string): EditResult => ({ ok: false, reason });

/** Places a new piece at the free tile nearest `tile`. */
export function addPiece(
  design: Design,
  kind: string,
  size: Size,
  tile: Tile,
): EditResult {
  const at = nearestFree(design, tile);
  if (at === null) return no("The floor is full. Delete a piece first.");
  const id = nextId(design, kind);
  const piece: DesignPiece = { id, kind, size, instances: 1, tile: at };
  return ok({ ...design, pieces: [...design.pieces, piece] }, id);
}

/** Moves a piece to the free tile nearest `tile`. */
export function movePiece(design: Design, id: string, tile: Tile): EditResult {
  const at = nearestFree(design, tile, id);
  if (at === null) return no("There is no room there.");
  return ok(mapPiece(design, id, (p) => ({ ...p, tile: at })));
}

/** Removes a piece, its cables, and the door's cable to it. */
export function removePiece(design: Design, id: string): EditResult {
  if (!design.pieces.some((p) => p.id === id)) return no(`No piece "${id}".`);
  return ok({
    ...design,
    pieces: design.pieces.filter((p) => p.id !== id),
    cables: design.cables.filter((c) => c.from !== id && c.to !== id),
    clients: design.clients.map((c) => (c.to === id ? { ...c, to: null } : c)),
  });
}

/**
 * Connects `from` to `to` with a sync cable: `from` calls `to`. From the
 * door, it sends the door's traffic to `to` (instead of wherever it went).
 */
export function connect(
  design: Design,
  from: string,
  to: string,
  mode: "sync" | "async" = "sync",
): EditResult {
  if (from === to) return no("A piece can't call itself.");
  if (to === DOOR) {
    return no(
      "Traffic only comes in through the door. Click the door first, then a piece.",
    );
  }
  if (!design.pieces.some((p) => p.id === to)) return no(`No piece "${to}".`);
  if (from === DOOR) {
    if (design.clients.length === 0)
      return no("Nobody comes in through this door.");
    if (design.clients.every((c) => c.to === to))
      return no("The door already sends its traffic there.");
    return ok({
      ...design,
      clients: design.clients.map((c) => ({ ...c, to })),
    });
  }
  if (!design.pieces.some((p) => p.id === from))
    return no(`No piece "${from}".`);
  if (design.cables.some((c) => c.from === from && c.to === to)) {
    return no(`${from} already calls ${to}.`);
  }
  const cable: DesignCable = { from, to, mode };
  return ok({ ...design, cables: [...design.cables, cable] });
}

/** Removes the cable from `from` to `to` (from the door: its traffic goes nowhere). */
export function removeCable(
  design: Design,
  from: string,
  to: string,
): EditResult {
  if (from === DOOR) {
    if (!design.clients.some((c) => c.to === to)) return no("No such cable.");
    return ok({
      ...design,
      clients: design.clients.map((c) =>
        c.to === to ? { ...c, to: null } : c,
      ),
    });
  }
  if (!design.cables.some((c) => c.from === from && c.to === to)) {
    return no("No such cable.");
  }
  return ok({
    ...design,
    cables: design.cables.filter((c) => !(c.from === from && c.to === to)),
  });
}

/** Sets whether `from` waits for `to` (sync) or hands it off (async). */
export function setCableMode(
  design: Design,
  from: string,
  to: string,
  mode: "sync" | "async",
): EditResult {
  if (from === DOOR)
    return no("The door's townsfolk always wait for an answer.");
  if (!design.cables.some((c) => c.from === from && c.to === to)) {
    return no("No such cable.");
  }
  return ok({
    ...design,
    cables: design.cables.map((c) =>
      c.from === from && c.to === to ? { ...c, mode } : c,
    ),
  });
}

/** Sets a piece's size. `sizes` are the sizes its component comes in. */
export function setSize(
  design: Design,
  id: string,
  size: Size,
  sizes: readonly Size[],
): EditResult {
  if (!sizes.includes(size)) return no("This piece comes in one size.");
  return ok(mapPiece(design, id, (p) => ({ ...p, size })));
}

/** Sets a piece's instances: a whole number, at least 1 (delete it to have none). */
export function setInstances(
  design: Design,
  id: string,
  n: number,
): EditResult {
  if (!Number.isInteger(n) || n < 1)
    return no("A piece needs at least one instance.");
  return ok(mapPiece(design, id, (p) => ({ ...p, instances: n })));
}

function mapPiece(
  design: Design,
  id: string,
  f: (p: DesignPiece) => DesignPiece,
): Design {
  return {
    ...design,
    pieces: design.pieces.map((p) => (p.id === id ? f(p) : p)),
  };
}

/** A design's undo/redo history: the past, the present and the undone future. */
export interface History {
  readonly past: readonly Design[];
  readonly present: Design;
  readonly future: readonly Design[];
}

/** Most edits kept for undo. */
export const HISTORY_LIMIT = 100;

export function historyOf(design: Design): History {
  return { past: [], present: design, future: [] };
}

/** A new present; the old one can be undone, and the undone future is dropped. */
export function commit(h: History, design: Design): History {
  if (design === h.present) return h;
  return {
    past: [...h.past, h.present].slice(-HISTORY_LIMIT),
    present: design,
    future: [],
  };
}

export function undo(h: History): History {
  const prev = h.past.at(-1);
  if (prev === undefined) return h;
  return {
    past: h.past.slice(0, -1),
    present: prev,
    future: [h.present, ...h.future],
  };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (next === undefined) return h;
  return {
    past: [...h.past, h.present],
    present: next,
    future: h.future.slice(1),
  };
}

/** A tile as a scenario "position" cell: tiles per plan step along u and v. */
export function tileToCell(
  tile: Tile,
  step: { readonly flow: number; readonly row: number },
): { x: number; y: number } {
  return { x: tile.u / step.flow, y: tile.v / step.row };
}

/**
 * What the data center view draws for a design: its pieces where the
 * player put them, its cables in order (so they match the snapshot's
 * edges), then the door and its cables. `names` are the components'
 * display names.
 */
export function designMap(
  design: Design,
  step: { readonly flow: number; readonly row: number },
  names: Readonly<Record<string, string>>,
  doorName: string,
): DataCenterMap {
  const entries = [
    ...new Set(
      design.clients.map((c) => c.to).filter((t): t is string => t !== null),
    ),
  ];
  return {
    nodes: [
      ...design.pieces.map((p) => ({
        id: p.id,
        kind: p.kind,
        name: names[p.kind] ?? p.kind,
        position: tileToCell(p.tile, step),
      })),
      {
        id: DOOR,
        kind: "door",
        name: doorName,
        position: tileToCell(DOOR_TILE, step),
      },
    ],
    edges: [
      ...design.cables.map((c) => ({
        from: c.from,
        to: c.to,
        mode: c.mode,
        filter: filterOf(c),
      })),
      ...entries.map((to) => ({
        from: DOOR,
        to,
        mode: "sync" as const,
        filter: null,
      })),
    ],
    entries,
  };
}

function filterOf(c: DesignCable): "read" | "write" | "static" | null {
  const f = c.extra?.["filter"];
  return f === "read" || f === "write" || f === "static" ? f : null;
}
