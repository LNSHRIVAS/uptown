// The small things that make the district feel lived in: trees of several
// kinds in the park and the gardens, each house's front path, picket fence,
// mailbox and flowers, and the plaza round the fountain with benches,
// flower pots and a few citizens sitting. Plain data from the layout, with
// a fixed hash for the variety (the same town every load), tested without
// a renderer. Kenney models are drawn by TownModels.tsx, the benches,
// mailboxes and seated citizens are built in code (Props.tsx, Citizens.tsx).
import { tileCentre, type Point, type TownLayout } from "./townLayout";
import { townTheme as defaultTheme, type TownTheme } from "./townTheme";

/** One copy of a Kenney model, in world units. */
export interface Prop {
  readonly model: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Turn about y, radians. */
  readonly turn: number;
  readonly scale: number;
}

/** Something facing a way: heading is radians about y, 0 facing +z (south). */
export interface Facing extends Point {
  readonly heading: number;
}

export interface TownProps {
  readonly models: readonly Prop[];
  readonly benches: readonly Facing[];
  readonly mailboxes: readonly Facing[];
  /** Citizens sitting on the plaza's benches. */
  readonly seated: readonly Facing[];
}

/** A fixed hash of two integers and a salt to [0, 1). */
export function hash2(a: number, b: number, salt: number): number {
  let h = Math.imul(a + 0x9e37, 0x85ebca6b) ^ Math.imul(b + 0x7f4a, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(salt + 1, 0x27d4eb2f), 0x165667b1);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** The park's and gardens' tree spots: tiles with one to three trees. */
export const TREE_TILES: readonly (readonly [number, number])[] = [
  [0, 0],
  [2, 0],
  [3, 0],
  [5, 0],
  [8, 0],
  [10, 0],
  [11, 0],
  [1, 1],
  [11, 1],
  [0, 5],
  [3, 5],
  [7, 5],
  [11, 5],
  [1, 6],
  [5, 6],
  [9, 6],
  [8, 7],
  [0, 9],
  [4, 9],
  [7, 9],
  [9, 9],
  [11, 9],
];

/** The plaza: the fountain tile, round which the benches stand. */
const FOUNTAIN: readonly [number, number] = [8, 2];

const pick = <T>(list: readonly T[], u: number): T =>
  list[Math.min(list.length - 1, Math.floor(u * list.length))]!;

function trees(t: TownTheme): Prop[] {
  const p = t.props;
  const evergreen = p.trees.filter((m) => !m.endsWith("_fall"));
  const fall = p.trees.filter((m) => m.endsWith("_fall"));
  const out: Prop[] = [];
  for (const [i, j] of TREE_TILES) {
    const c = tileCentre(i, j);
    const n = 1 + Math.floor(hash2(i, j, 1) * 3);
    for (let k = 0; k < n; k++) {
      const u = (s: number) => hash2(i * 7 + k, j * 13 + k, s);
      // Spread within the tile, keeping off its edges (and the sidewalks).
      const x = c.x + (n === 1 ? 0 : (u(2) - 0.5) * 0.6);
      const z = c.z + (n === 1 ? 0 : (u(3) - 0.5) * 0.6);
      const model =
        u(4) < p.fallShare ? pick(fall, u(5)) : pick(evergreen, u(5));
      const [lo, hi] = p.treeScale;
      out.push({
        model,
        x,
        y: 0,
        z,
        turn: u(6) * Math.PI * 2,
        scale: lo + (hi - lo) * u(7),
      });
    }
    // A bush or a rock at the foot of some of them.
    if (hash2(i, j, 8) < 0.6) {
      const under = hash2(i, j, 9) < 0.75 ? p.bushes : p.rocks;
      out.push({
        model: pick(under, hash2(i, j, 10)),
        x: c.x + (hash2(i, j, 11) - 0.5) * 0.7,
        y: 0,
        z: c.z + 0.28,
        turn: hash2(i, j, 12) * Math.PI * 2,
        scale: 0.7,
      });
    }
  }
  return out;
}

/** Each house's front path, a picket fence either side of it, flowers and a mailbox. */
function gardens(
  layout: TownLayout,
  t: TownTheme,
): { models: Prop[]; mailboxes: Facing[] } {
  const p = t.props;
  const h = t.houses;
  const models: Prop[] = [];
  const mailboxes: Facing[] = [];
  // Where a house's front wall stands, from its tile's centre.
  const depth = 1.03 * h.scale;
  const front = -0.5 + h.setback + depth;
  layout.houses.forEach((house, k) => {
    const c = tileCentre(house.i, house.j);
    const doorX = house.door.x;
    // The path, from the front wall to the sidewalk.
    const len = 0.5 - front;
    models.push({
      model: "path-stones-long",
      x: doorX,
      y: 0,
      z: c.z + front + len / 2,
      turn: 0,
      scale: len / 0.4,
    });
    // The fence along the front of the garden, with a gap for the path.
    for (const side of [-1, 1]) {
      const fx = c.x + side * 0.3;
      if (Math.abs(fx - doorX) < 0.22) continue;
      models.push({
        model: "fence",
        x: fx,
        y: 0,
        z: c.z + 0.46,
        turn: 0,
        scale: p.fenceScale,
      });
    }
    // Flowers in the front garden, away from the path.
    for (const side of [-1, 1]) {
      const fx = c.x + side * 0.34;
      if (Math.abs(fx - doorX) < 0.15) continue;
      models.push({
        model: pick(p.flowers, hash2(k, side + 3, 20)),
        x: fx,
        y: 0,
        z: c.z + front + 0.08,
        turn: hash2(k, side + 3, 21) * Math.PI * 2,
        scale: 0.55,
      });
    }
    // Every other house has a planter by the door.
    if (k % 2 === 0)
      models.push({
        model: "planter",
        x: doorX - 0.16,
        y: 0,
        z: c.z + front + 0.06,
        turn: 0,
        scale: 0.42,
      });
    // The mailbox beside the path, by the sidewalk, facing the street.
    mailboxes.push({ x: doorX + 0.11, z: c.z + 0.4, heading: 0 });
  });
  return { models, mailboxes };
}

/** The plaza round the fountain: benches facing it, flower pots, flowers, people sitting. */
function plaza(t: TownTheme): {
  models: Prop[];
  benches: Facing[];
  seated: Facing[];
} {
  const p = t.props;
  const f = tileCentre(...FOUNTAIN);
  const benches: Facing[] = [
    // Two along the back, facing the fountain (south).
    { x: f.x - 0.38, z: f.z - 0.78, heading: 0 },
    { x: f.x + 0.38, z: f.z - 0.78, heading: 0 },
    // One on each side, facing in.
    { x: f.x - 0.85, z: f.z - 0.05, heading: Math.PI / 2 },
    { x: f.x + 0.85, z: f.z - 0.2, heading: -Math.PI / 2 },
  ];
  // Who sits where: offsets along each bench's seat.
  const seats: [number, number][] = [
    [0, -0.07],
    [1, 0.08],
    [2, -0.08],
    [2, 0.08],
    [3, 0],
  ];
  const seated = seats.map(([b, along]) => {
    const bench = benches[b]!;
    // Along the seat is across the heading.
    return {
      x: bench.x + Math.cos(bench.heading) * along,
      z: bench.z - Math.sin(bench.heading) * along,
      heading: bench.heading,
    };
  });
  const models: Prop[] = [];
  // Pots with flowers at the plaza's back corners and by the west bench.
  const pots: Point[] = [
    { x: f.x - 1.3, z: f.z - 0.85 },
    { x: f.x + 1.3, z: f.z - 0.85 },
    { x: f.x - 1.3, z: f.z + 0.75 },
  ];
  pots.forEach((pt, k) => {
    models.push({ model: "pot_large", ...pt, y: 0, turn: 0, scale: 0.55 });
    models.push({
      model: pick(p.flowers, hash2(k, 7, 30)),
      ...pt,
      y: 0.08,
      turn: hash2(k, 7, 31) * Math.PI,
      scale: 0.6,
    });
  });
  // A ring of flowers round the fountain, open towards the bakery's crowd.
  for (let k = 0; k < 7; k++) {
    const a = Math.PI * (0.55 + (k * 1.3) / 6);
    models.push({
      model: pick(p.flowers, hash2(k, 9, 32)),
      x: f.x + Math.cos(a) * 0.55,
      y: 0,
      z: f.z - Math.sin(a) * 0.55,
      turn: hash2(k, 9, 33) * Math.PI * 2,
      scale: 0.5,
    });
  }
  return { models, benches, seated };
}

/** Every prop in the district. */
export function townProps(
  layout: TownLayout,
  t: TownTheme = defaultTheme,
): TownProps {
  const g = gardens(layout, t);
  const pl = plaza(t);
  return {
    models: [...trees(t), ...g.models, ...pl.models],
    benches: pl.benches,
    mailboxes: g.mailboxes,
    seated: pl.seated,
  };
}

/** The tile a point is on. */
export function tileOf(
  layout: TownLayout,
  p: Point,
): { readonly i: number; readonly j: number } {
  return {
    i: Math.round(p.x + (layout.width - 1) / 2),
    j: Math.round(p.z + (layout.depth - 1) / 2),
  };
}
