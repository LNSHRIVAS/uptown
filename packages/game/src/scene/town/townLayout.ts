// The bakery district on a tile grid: streets, houses, the park, the town
// square, the bakery and the data center at the edge of town, and the
// routes citizens walk between them. Plain data and pure functions, tested
// without a renderer. One tile is one world unit (a Kenney tile); tile
// (i, j) has its centre at world (i − (W − 1) / 2, j − (D − 1) / 2), x
// east and z south, so the camera (from the south-east) sees the fronts.
import { townTheme as defaultTheme, type TownTheme } from "./townTheme";

/**
 * The Kenney ground tiles (scenes in public/models/town.glb). Houses are
 * Kenney models too (`House.model`), trees and small things are props
 * (town/townProps.ts), the bakery and the data center are code-built.
 */
export type TileModel =
  | "grass"
  | "pavement"
  | "pavement-fountain"
  | "road-straight"
  | "road-straight-lightposts"
  | "road-split"
  | "road-corner"
  | "road-intersection";

export interface Point {
  readonly x: number;
  readonly z: number;
}

export interface Tile {
  readonly model: TileModel;
  readonly i: number;
  readonly j: number;
  /** Quarter turns about y, counter-clockwise seen from above. */
  readonly turns: number;
}

export interface House {
  readonly id: string;
  /** Its Kenney model (a key of townTheme.houses.models). */
  readonly model: string;
  /** Its colours (townTheme.houses.styles), by index. */
  readonly style: number;
  readonly i: number;
  readonly j: number;
  readonly turns: number;
  /** Where its citizens step out, just in front of the door. */
  readonly door: Point;
}

/** A building in the town that hosts a service (the bakery). */
export interface ServiceBuilding {
  readonly id: string;
  readonly name: string;
  /** Its tiles: from (i, j), `w` along x. */
  readonly i: number;
  readonly j: number;
  readonly w: number;
  /** The middle of its tiles. */
  readonly centre: Point;
  readonly turns: number;
  readonly door: Point;
  /**
   * Where the waiting crowd stands, nearest the door first: a line along
   * the sidewalk, then a loose cluster beside it.
   */
  readonly crowdSlots: readonly Point[];
}

export interface DataCenterBuilding {
  /** The tiles it covers: from (i, j), `w` along x and `d` along z. */
  readonly i: number;
  readonly j: number;
  readonly w: number;
  readonly d: number;
  readonly centre: Point;
}

export interface TownLayout {
  /** Tiles along x and z. */
  readonly width: number;
  readonly depth: number;
  readonly tiles: readonly Tile[];
  readonly houses: readonly House[];
  readonly services: readonly ServiceBuilding[];
  readonly dataCenter: DataCenterBuilding;
  /** Every house's route to every service, by `${house}->${service}`: door to door. */
  readonly routes: ReadonlyMap<string, readonly Point[]>;
}

/** The bakery's door, west of centre by this share of its width, towards the waiting line. */
export const BAKERY_DOOR = 0.3;

const W = 12;
const D = 10;
/** Main street (along x), the front street (along x) and the cross street (along z). */
const MAIN_J = 4;
const FRONT_J = 8;
const CROSS_I = 6;

export const tileCentre = (i: number, j: number): Point => ({
  x: i - (W - 1) / 2,
  z: j - (D - 1) / 2,
});

/** The district's tiles, row by row: what is on every cell. */
function tiles(): Tile[] {
  const out: Tile[] = [];
  // Ground everywhere first; buildings stand on grass or pavement, trees
  // and the plaza's benches are props (townProps.ts).
  const square = new Set([
    "7,1",
    "8,1",
    "9,1",
    "7,2",
    "9,2",
    "7,3",
    "8,3",
    "9,3",
    "8,2",
  ]);
  for (let j = 0; j < D; j++) {
    for (let i = 0; i < W; i++) {
      const key = `${i},${j}`;
      if (j === MAIN_J || j === FRONT_J) {
        // Streets along x, with lamp posts every other tile on main street.
        if (i === CROSS_I) {
          // T junctions where the cross street meets them.
          out.push({ model: "road-split", i, j, turns: j === MAIN_J ? 2 : 0 });
        } else {
          const lamps = j === MAIN_J && i % 3 === 1;
          out.push({
            model: lamps ? "road-straight-lightposts" : "road-straight",
            i,
            j,
            turns: 1,
          });
        }
        continue;
      }
      if (i === CROSS_I && j > MAIN_J && j < FRONT_J) {
        out.push({ model: "road-straight", i, j, turns: 0 });
        continue;
      }
      if (square.has(key)) {
        out.push({
          model: key === "8,2" ? "pavement-fountain" : "pavement",
          i,
          j,
          turns: 0,
        });
        continue;
      }
      out.push({ model: "grass", i, j, turns: 0 });
    }
  }
  return out;
}

/** Each house's model and colours, so neighbours differ. */
const HOUSE_MODELS = [
  "building-type-c",
  "building-type-h",
  "building-type-k",
  "building-type-a",
  "building-type-i",
  "building-type-e",
  "building-type-g",
  "building-type-k",
  "building-type-i",
  "building-type-c",
];
const HOUSE_STYLES = [0, 1, 2, 3, 4, 2, 0, 4, 1, 3];

/** The doorstep in front of a building on tile (i, j) facing south (+z), `dx` along x. */
function doorOf(i: number, j: number, t: TownTheme, dx = 0): Point {
  const c = tileCentre(i, j);
  return { x: c.x + dx, z: c.z + t.citizens.doorstep };
}

function houses(t: TownTheme): House[] {
  // Six along main street's north side, four along the front street's.
  const cells: [number, number][] = [
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
    [4, 3],
    [5, 3],
    [1, 7],
    [2, 7],
    [3, 7],
    [4, 7],
  ];
  return cells.map(([i, j], k) => {
    const model = HOUSE_MODELS[k]!;
    const dx = (t.houses.models[model] ?? 0) * t.houses.scale;
    return {
      id: `house-${k + 1}`,
      model,
      style: HOUSE_STYLES[k]!,
      i,
      j,
      turns: 0,
      door: doorOf(i, j, t, dx),
    };
  });
}

function bakery(t: TownTheme): ServiceBuilding {
  // Two tiles wide, on main street's north side by the plaza.
  const i = 10;
  const j = 3;
  const w = 2;
  const centre = { x: tileCentre(i, j).x + (w - 1) / 2, z: tileCentre(i, j).z };
  // Its door is west of centre (cottages.ts), towards the waiting line.
  const door = {
    x: centre.x - t.cottages.bakery.width * BAKERY_DOOR,
    z: centre.z + t.citizens.doorstep,
  };
  const c = t.crowd;
  // The line: west along main street's north sidewalk, from the door.
  const walk = tileCentre(i, MAIN_J).z - t.citizens.sidewalk;
  const line: Point[] = Array.from({ length: c.lineSlots }, (_, k) => ({
    x: door.x - 0.12 - k * c.spacing,
    z: walk,
  }));
  // Then a loose cluster on the square's front row, beside the line.
  const sq = tileCentre(9, 3);
  const cluster: Point[] = Array.from({ length: 40 }, (_, k) => {
    const row = Math.floor(k / c.clusterColumns);
    const col = k % c.clusterColumns;
    return {
      x:
        sq.x +
        0.3 -
        col * c.clusterSpacing -
        (row % 2) * (c.clusterSpacing / 2),
      z: sq.z + 0.3 - row * c.clusterSpacing,
    };
  });
  return {
    id: "bakery",
    name: "Bakery",
    i,
    j,
    w,
    centre,
    turns: 0,
    door,
    crowdSlots: [...line, ...cluster],
  };
}

/**
 * A house's route to a service's door, along the sidewalks: out of the
 * door to its street's sidewalk, along it (up the cross street for the
 * front street's houses, crossing main street), and in at the service's
 * door. Both buildings face south onto a street.
 */
export function route(
  from: Point & { readonly j: number },
  to: ServiceBuilding,
  t: TownTheme = defaultTheme,
): Point[] {
  const sw = t.citizens.sidewalk;
  const mainNorth = tileCentre(0, MAIN_J).z - sw;
  const points: Point[] = [{ x: from.x, z: from.z }];
  if (from.j === MAIN_J - 1) {
    points.push({ x: from.x, z: mainNorth });
  } else {
    // Front street's north sidewalk, east to the cross street, up it,
    // across main street.
    const frontNorth = tileCentre(0, FRONT_J).z - sw;
    const crossEast = tileCentre(CROSS_I, 0).x + sw;
    points.push({ x: from.x, z: frontNorth });
    points.push({ x: crossEast, z: frontNorth });
    points.push({ x: crossEast, z: tileCentre(0, MAIN_J).z + sw });
    points.push({ x: crossEast, z: mainNorth });
  }
  points.push({ x: to.door.x, z: mainNorth });
  points.push(to.door);
  return points;
}

/** Length of a polyline. */
export function pathLength(points: readonly Point[]): number {
  let s = 0;
  for (let k = 1; k < points.length; k++)
    s += Math.hypot(
      points[k]!.x - points[k - 1]!.x,
      points[k]!.z - points[k - 1]!.z,
    );
  return s;
}

/** The point `d` along a polyline (clamped to its ends), and the heading there (radians about y). */
export function along(
  points: readonly Point[],
  d: number,
): { readonly x: number; readonly z: number; readonly heading: number } {
  let left = Math.max(0, d);
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1]!;
    const b = points[k]!;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len === 0) continue;
    const heading = Math.atan2(b.x - a.x, b.z - a.z);
    if (left <= len || k === points.length - 1) {
      const f = Math.min(1, left / len);
      return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, heading };
    }
    left -= len;
  }
  const p = points[0] ?? { x: 0, z: 0 };
  return { x: p.x, z: p.z, heading: 0 };
}

/** The bakery district. */
export function bakeryDistrict(t: TownTheme = defaultTheme): TownLayout {
  const hs = houses(t);
  const services = [bakery(t)];
  const routes = new Map<string, Point[]>();
  for (const h of hs)
    for (const s of services)
      routes.set(`${h.id}->${s.id}`, route({ ...h.door, j: h.j }, s, t));
  const dc = { i: 10, j: 6, w: 2, d: 2 };
  const a = tileCentre(dc.i, dc.j);
  const b = tileCentre(dc.i + dc.w - 1, dc.j + dc.d - 1);
  return {
    width: W,
    depth: D,
    tiles: tiles(),
    houses: hs,
    services,
    dataCenter: { ...dc, centre: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 } },
    routes,
  };
}

/** Which tiles buildings stand on, so the tests can check nothing overlaps. */
export function occupied(layout: TownLayout): Map<string, string> {
  const out = new Map<string, string>();
  const put = (i: number, j: number, what: string) => {
    const key = `${i},${j}`;
    const was = out.get(key);
    out.set(key, was === undefined ? what : `${was}+${what}`);
  };
  for (const h of layout.houses) put(h.i, h.j, h.id);
  for (const s of layout.services)
    for (let di = 0; di < s.w; di++) put(s.i + di, s.j, s.id);
  const dc = layout.dataCenter;
  for (let di = 0; di < dc.w; di++)
    for (let dj = 0; dj < dc.d; dj++) put(dc.i + di, dc.j + dj, "data-center");
  return out;
}

/**
 * The town's services in the scenario's order of entry nodes: the first
 * entry is the bakery, and so on. Entries beyond the town's buildings have
 * no building yet (later districts); buildings beyond the entries stay
 * quiet.
 */
export function assignServices(
  layout: TownLayout,
  entries: readonly string[],
): { readonly building: ServiceBuilding; readonly entry: string }[] {
  const out: { building: ServiceBuilding; entry: string }[] = [];
  layout.services.forEach((building, k) => {
    const entry = entries[k];
    if (entry !== undefined) out.push({ building, entry });
  });
  return out;
}
