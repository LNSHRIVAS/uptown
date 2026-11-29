// The citizens walking about the town: a cosmetic sample of the traffic,
// not the traffic itself. Each frame `stepCitizens` spawns walkers at the
// rate townVisuals.ts derives from the snapshot, walks them along their
// routes, and at the crowd's tail decides how each visit ends from the
// service's error share: they join the crowd (and later one walks out of
// the door with a heart or a check), or turn around under a storm cloud.
// Plain data and a pure step with its own deterministic hash, tested
// without a renderer. Nothing here feeds back into the simulation.
import { along, pathLength, type Point, type TownLayout } from "./townLayout";
import { townTheme as defaultTheme, type TownTheme } from "./townTheme";
import { visitOutcome } from "./townVisuals";

/** A uniform draw in [0, 1) from an integer and a salt (a small hash, deterministic). */
export function hash01(n: number, salt: number): number {
  let h =
    (Math.imul(n | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca77)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/** How one citizen looks: clothes, sizes and accessories, fixed by its id. */
export interface CitizenLook {
  readonly clothes: string;
  readonly skin: string;
  /** null: no hat. */
  readonly hat: string | null;
  readonly bag: string | null;
  /** Scales on the theme's body height, body width and head. */
  readonly height: number;
  readonly width: number;
  readonly head: number;
  /** Walking speed, world units per second. */
  readonly speed: number;
  /** Phase of the walking bob, 0–1. */
  readonly phase: number;
}

const pick = <T>(xs: readonly T[], u: number): T =>
  xs[Math.min(xs.length - 1, Math.floor(u * xs.length))]!;

export function citizenLook(
  id: number,
  t: TownTheme = defaultTheme,
): CitizenLook {
  const c = t.citizens;
  const spread = (u: number, s: number) => 1 + (u * 2 - 1) * s;
  return {
    clothes: pick(c.clothes, hash01(id, 1)),
    skin: pick(c.skins, hash01(id, 2)),
    hat: hash01(id, 3) < c.hatShare ? pick(c.hats, hash01(id, 4)) : null,
    bag: hash01(id, 5) < c.bagShare ? pick(c.bags, hash01(id, 6)) : null,
    height: spread(hash01(id, 7), c.heightSpread),
    width: spread(hash01(id, 8), c.widthSpread),
    head: spread(hash01(id, 9), c.headSpread),
    speed: c.speed * spread(hash01(id, 10), c.speedSpread),
    phase: hash01(id, 11),
  };
}

export type Icon = "heart" | "check" | "cloud";

export interface Walker {
  readonly id: number;
  /** Its route's key in TownLayout.routes, walked from house to service. */
  readonly route: string;
  readonly service: number;
  /** Distance along the route from the house, world units. */
  readonly d: number;
  /** +1 towards the service, −1 home. */
  readonly dir: 1 | -1;
  readonly icon: Icon | null;
  /** Animation ms at which its icon appeared. */
  readonly iconAt: number;
}

export interface CitizenState {
  readonly nextId: number;
  /** Per service: fractional arrivals and departures carried to the next frame. */
  readonly carry: readonly { readonly out: number; readonly back: number }[];
  readonly walkers: readonly Walker[];
}

export const emptyCitizens = (services: number): CitizenState => ({
  nextId: 1,
  carry: Array.from({ length: services }, () => ({ out: 0, back: 0 })),
  walkers: [],
});

/** What the town shows for one service this frame (from townVisuals.serviceLook). */
export interface ServiceInput {
  readonly walkersPerSecond: number;
  readonly errorShare: number;
  /** The crowd outside (continuous count). */
  readonly crowd: number;
  readonly icon: "heart" | "check";
}

/**
 * How far before the door, along the route, the crowd's tail stands: the
 * doorstep to the sidewalk, then the line along it. Arriving citizens stop
 * there; the cluster beyond the line stands beside the sidewalk.
 */
export function tailDistance(
  layout: TownLayout,
  service: number,
  crowd: number,
  t: TownTheme = defaultTheme,
): number {
  const s = layout.services[service]!;
  const step = Math.abs(s.crowdSlots[0]!.z - s.door.z);
  const inLine = Math.min(Math.ceil(crowd), t.crowd.lineSlots);
  return step + 0.12 + inLine * t.crowd.spacing;
}

const lengths = new WeakMap<readonly Point[], number>();
function lengthOf(points: readonly Point[]): number {
  let l = lengths.get(points);
  if (l === undefined) {
    l = pathLength(points);
    lengths.set(points, l);
  }
  return l;
}

/**
 * One frame of the town's walkers: spawn, walk, decide at the crowd's tail.
 * `dt` is wall seconds (0 while paused: nothing moves), `timeMs` the
 * animation clock, `max` the most walkers to draw.
 */
export function stepCitizens(
  state: CitizenState,
  services: readonly ServiceInput[],
  layout: TownLayout,
  dt: number,
  timeMs: number,
  max: number,
  t: TownTheme = defaultTheme,
): CitizenState {
  if (dt <= 0) return state;
  let nextId = state.nextId;
  const walkers: Walker[] = [];
  const houses = layout.houses;
  // Walk, and decide at the tail.
  for (const w of state.walkers) {
    const points = layout.routes.get(w.route)!;
    const len = lengthOf(points);
    const speed = citizenLook(w.id, t).speed;
    const d = w.d + w.dir * speed * dt;
    if (w.dir === -1) {
      if (d > 0) walkers.push({ ...w, d });
      continue; // home
    }
    const svc = services[w.service];
    const tail = len - tailDistance(layout, w.service, svc?.crowd ?? 0, t);
    if (d < tail) {
      walkers.push({ ...w, d });
      continue;
    }
    // At the crowd's tail: the visit's outcome, from the service's errors.
    const outcome = visitOutcome(svc?.errorShare ?? 0, hash01(w.id, 20));
    if (outcome === "error") {
      walkers.push({ ...w, d: tail, dir: -1, icon: "cloud", iconAt: timeMs });
    }
    // A success joins the crowd (or walks into the shop).
  }
  // Spawn: out of the houses, and back out of each service's door.
  const carry = services.map((s, k) => {
    const c = state.carry[k] ?? { out: 0, back: 0 };
    let out = c.out + s.walkersPerSecond * dt;
    let back = c.back + s.walkersPerSecond * (1 - s.errorShare) * dt;
    const room = () => walkers.length < max - Math.ceil(s.crowd);
    while (out >= 1) {
      out -= 1;
      if (!room()) continue;
      const id = nextId++;
      const house = houses[Math.floor(hash01(id, 30) * houses.length)]!;
      const svc = layout.services[k]!;
      walkers.push({
        id,
        route: `${house.id}->${svc.id}`,
        service: k,
        d: 0,
        dir: 1,
        icon: null,
        iconAt: 0,
      });
    }
    while (back >= 1) {
      back -= 1;
      if (!room()) continue;
      const id = nextId++;
      const house = houses[Math.floor(hash01(id, 30) * houses.length)]!;
      const svc = layout.services[k]!;
      const key = `${house.id}->${svc.id}`;
      walkers.push({
        id,
        route: key,
        service: k,
        d: lengthOf(layout.routes.get(key)!),
        dir: -1,
        icon: s.icon,
        iconAt: timeMs,
      });
    }
    return { out, back };
  });
  return { nextId, carry, walkers };
}

/** Where a walker is and which way it faces, and its bob height this frame. */
export function walkerPose(
  w: Walker,
  layout: TownLayout,
  timeMs: number,
  reducedMotion: boolean,
  t: TownTheme = defaultTheme,
): {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly bob: number;
} {
  const p = along(layout.routes.get(w.route)!, w.d);
  const look = citizenLook(w.id, t);
  const c = t.citizens;
  const bob = reducedMotion
    ? 0
    : c.bobHeight *
      Math.abs(
        Math.sin(
          Math.PI *
            ((timeMs / 1000) * c.stepsPerSecond * (look.speed / c.speed) +
              look.phase),
        ),
      );
  return {
    x: p.x,
    z: p.z,
    heading: w.dir === 1 ? p.heading : p.heading + Math.PI,
    bob,
  };
}

/** An icon's size (0–1) and rise this frame: pops in, floats up, fades out. */
export function iconPhase(
  icon: Icon,
  iconAt: number,
  timeMs: number,
  t: TownTheme = defaultTheme,
): { readonly scale: number; readonly rise: number } {
  const life =
    icon === "cloud" ? t.outcomes.cloudLifeMs : t.outcomes.iconLifeMs;
  const age = (timeMs - iconAt) / life;
  if (age < 0 || age >= 1) return { scale: 0, rise: 0 };
  const popIn = Math.min(1, age / 0.12);
  const fade = age > 0.75 ? 1 - (age - 0.75) / 0.25 : 1;
  const rise = icon === "cloud" ? 0 : t.outcomes.iconRise * age;
  return { scale: popIn * fade, rise };
}
