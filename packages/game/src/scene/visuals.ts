// Snapshot → visual parameters: how hot each block looks, how long its
// queue's line is, how many packets run along each cable and how fast, how
// many red puffs rise off it, how full a broker's shelves are. Pure
// functions of the (interpolated) snapshot, the theme and a clock, tested
// without a renderer. The components only apply what these return
// (CLAUDE.md principle 1: the view derives everything from snapshots).
import type { EdgeMetrics, NodeMetrics } from "@uptown/sim";
import { theme as defaultTheme, type Theme } from "./theme";

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

/** A colour as 0–1 channels, ready for three's Color.setRGB. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

/** The heat ramp's colour at a utilization, clamped to 0–1. */
export function heatColor(utilization: number, t: Theme = defaultTheme): Rgb {
  const stops = t.heat.stops;
  const u = clamp(utilization, 0, 1);
  for (let i = 1; i < stops.length; i++) {
    const [u1, c1] = stops[i]!;
    if (u <= u1) {
      const [u0, c0] = stops[i - 1]!;
      return mix(hexToRgb(c0), hexToRgb(c1), (u - u0) / (u1 - u0));
    }
  }
  return hexToRgb(stops.at(-1)![1]);
}

/** How a node's block looks this frame. */
export interface NodeLook {
  /** Its utilization clamped to 0–1: how warm it is. */
  readonly warmth: number;
  /** Past 100%: shown as "overloaded", never as a number. */
  readonly overloaded: boolean;
  readonly glowColor: Rgb;
  readonly glowOpacity: number;
  /** The window light: emissive colour and intensity of the block's accents. */
  readonly windowColor: Rgb;
  readonly windowIntensity: number;
  /** The roof light's brightness, 0 (off) to 1; it pulses while overloaded. */
  readonly roofLight: number;
}

/**
 * Utilization → the block's look. A down node (or no metrics yet) is dark:
 * no glow, no window light. `timeMs` drives the overload pulse.
 */
export function nodeLook(
  m: Pick<NodeMetrics, "utilization" | "down"> | undefined,
  timeMs: number,
  t: Theme = defaultTheme,
): NodeLook {
  const h = t.heat;
  if (m === undefined || m.down) {
    return {
      warmth: 0,
      overloaded: false,
      glowColor: heatColor(0, t),
      glowOpacity: 0,
      windowColor: heatColor(0, t),
      windowIntensity: 0,
      roofLight: 0,
    };
  }
  const warmth = clamp(m.utilization, 0, 1);
  const overloaded = isOverloaded(m.utilization);
  const color = heatColor(warmth, t);
  // A smooth pulse between 0.25 and 1: never fully off, so it reads as a light.
  const pulse =
    0.625 + 0.375 * Math.cos((2 * Math.PI * timeMs) / h.roofPulseMs);
  return {
    warmth,
    overloaded,
    glowColor: color,
    glowOpacity: h.glowIdle + (h.glowFull - h.glowIdle) * warmth,
    windowColor: color,
    windowIntensity: h.windowIdle + (h.windowFull - h.windowIdle) * warmth,
    roofLight: overloaded ? pulse : 0,
  };
}

/** Past 100%: more arrives than the node can serve. */
export const isOverloaded = (utilization: number) => utilization > 1;

/** Utilization as the player reads it: a percentage up to 100%, then "overloaded". */
export function utilizationText(utilization: number): string {
  return isOverloaded(utilization)
    ? "overloaded"
    : `${Math.round(clamp(utilization, 0, 1) * 100)}%`;
}

/**
 * A log scale that grows by `perDoubling` each time the value doubles and
 * stops at `max`: 0 → 0, 1 → perDoubling, 3 → 2 × perDoubling, ... It is
 * continuous, so an item can grow in (see `slotScale`) instead of popping.
 */
export function logCount(value: number, perDoubling: number, max: number) {
  if (!(value > 0)) return 0;
  return Math.min(max, Math.log2(1 + value) * perDoubling);
}

/** How much of slot `i` (counting from 0) a continuous count fills: 0 to 1. */
export const slotScale = (count: number, i: number) => clamp(count - i, 0, 1);

/**
 * Queue depth → how many figures stand in line (continuous, capped). The
 * first half request waiting shows nobody: a steady queue's mean of 0.2
 * is a line that is empty most of the time.
 */
export function crowdCount(queueDepth: number, t: Theme = defaultTheme) {
  return logCount(queueDepth - 0.5, t.crowd.perDoubling, t.crowd.max);
}

/**
 * Where figure `i` stands, on the plan relative to the node's centre: a
 * line running back up the flow (−u) beside the incoming cable (+v).
 */
export function crowdSlot(i: number, t: Theme = defaultTheme) {
  return { u: -(t.crowd.start + i * t.crowd.spacing), v: t.crowd.side };
}

/** A broker's backlog → how many parcels sit on its shelves (continuous, capped). */
export function shelfCount(backlog: number, t: Theme = defaultTheme) {
  const s = t.shelves;
  return logCount(backlog - 0.5, s.perDoubling, s.rows * s.perRow);
}

/**
 * Where parcel `i` sits: left to right along a shelf, bottom shelf first.
 * u along the shelf from its centre, v on the plan from the node's centre,
 * y the height of the parcel's centre.
 */
export function shelfSlot(i: number, t: Theme = defaultTheme) {
  const s = t.shelves;
  const row = Math.floor(i / s.perRow);
  const col = i % s.perRow;
  const pitch = s.width / s.perRow;
  return {
    u: -s.width / 2 + pitch * (col + 0.5),
    v: s.offsetV,
    y: (row + 1) * s.rowHeight - s.rowHeight / 2 + s.parcelSize / 2 - 0.05,
  };
}

/** The age of a broker's oldest message, short: "<1 s", "42 s", "3.5 min", "2.1 h", "1.5 d". */
export function ageText(ms: number): string {
  const s = ms / 1000;
  if (s < 1) return "<1 s";
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${(s / 60).toFixed(1)} min`;
  if (s < 86_400) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86_400).toFixed(1)} d`;
}

/** Traffic classes along a cable. */
export type PacketKind = "live" | "job" | "ghost";

/** One cable's traffic this frame: packets per class (continuous) and their speed. */
export interface CableTraffic {
  readonly live: number;
  readonly job: number;
  readonly ghost: number;
  /** World units per second. */
  readonly speed: number;
}

/**
 * The speed packets move at, from the response time of the node they run
 * to: a fast hop is quick, a slow one crawls. null (no data) moves slowest.
 */
export function packetSpeed(
  responseMs: number | null,
  t: Theme = defaultTheme,
) {
  const tr = t.traffic;
  if (responseMs === null) return tr.minSpeed;
  return Math.max(
    tr.minSpeed,
    tr.fast / (1 + Math.log10(Math.max(1, responseMs))),
  );
}

/**
 * Every cable's traffic: rate → packet count by class (log scale, capped
 * per cable), scaled down together so all of them fit the theme's budget.
 * `responseMs` gives the callee's response time for the speed.
 */
export function cableTraffic(
  edges: readonly (Pick<
    EdgeMetrics,
    "liveRate" | "jobRate" | "abandonedRate"
  > & { readonly responseMs: number | null })[],
  t: Theme = defaultTheme,
): CableTraffic[] {
  const tr = t.traffic;
  const count = (rate: number) => logCount(rate, tr.perDoubling, tr.perCable);
  const raw = edges.map((e) => ({
    live: count(e.liveRate),
    job: count(e.jobRate),
    ghost: count(e.abandonedRate),
    speed: packetSpeed(e.responseMs, t),
  }));
  // Whole packets the budget must hold: each class's count rounded up.
  const total = raw.reduce(
    (s, c) => s + Math.ceil(c.live) + Math.ceil(c.job) + Math.ceil(c.ghost),
    0,
  );
  if (total <= tr.maxPackets) return raw;
  const k = tr.maxPackets / total;
  // Rounding each scaled count down keeps the sum of ceilings within budget.
  const fit = (n: number) => Math.floor(n * k);
  return raw.map((c) => ({
    live: fit(c.live),
    job: fit(c.job),
    ghost: fit(c.ghost),
    speed: c.speed,
  }));
}

/**
 * The order the slots of a cable fill in as its count grows: a fixed
 * shuffle (the bit-reversal permutation), so the packets present stay
 * spread along the cable at any count, and none moves when one is added.
 */
export function slotOrder(slots: number): number[] {
  const bits = Math.max(1, Math.ceil(Math.log2(Math.max(2, slots))));
  const order: number[] = [];
  for (let i = 0; i < 1 << bits; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    if (r < slots) order.push(r);
  }
  return order;
}

/** One packet on a cable: how far along (0–1) and how big (0–1). */
export interface PacketPlace {
  readonly along: number;
  readonly scale: number;
}

/**
 * The packets of one class on one cable. Slots are evenly spaced and all
 * move together: `progress` is how many cable lengths they have travelled
 * (the component integrates speed / length over time). Slot j is the j-th
 * to fill in (slotOrder) and shows at slotScale(count, j), so a count
 * that grows or shrinks fades packets in and out where they are.
 */
export function packetsOnCable(
  progress: number,
  count: number,
  slots: number,
): PacketPlace[] {
  const order = slotOrder(slots);
  const out: PacketPlace[] = [];
  for (let j = 0; j < order.length; j++) {
    const scale = slotScale(count, j);
    if (scale <= 0) break;
    const along = (((progress + order[j]! / slots) % 1) + 1) % 1;
    out.push({ along, scale });
  }
  return out;
}

/** A polyline with its arc lengths, for placing packets along it. */
export interface Path3 {
  readonly points: readonly { x: number; y: number; z: number }[];
  /** Cumulative length at each point, from 0. */
  readonly at: readonly number[];
  readonly length: number;
}

export function pathOf(
  points: readonly { x: number; y: number; z: number }[],
): Path3 {
  const at = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    at.push(at[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  return { points, at, length: at.at(-1) ?? 0 };
}

/** The point a fraction `along` (0–1) of the way down a path. */
export function pointAlong(path: Path3, along: number) {
  const { points, at, length } = path;
  if (points.length === 0) return { x: 0, y: 0, z: 0 };
  const d = clamp(along, 0, 1) * length;
  let i = 1;
  while (i < points.length - 1 && at[i]! < d) i++;
  const a = points[i - 1] ?? points[0]!;
  const b = points[i] ?? a;
  const seg = (at[i] ?? 0) - (at[i - 1] ?? 0);
  const f = seg > 0 ? (d - at[i - 1]!) / seg : 0;
  return {
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    z: a.z + (b.z - a.z) * f,
  };
}

/** Error rate → how many red puffs rise off a node at once (continuous, capped). */
export function puffCount(errorRate: number, t: Theme = defaultTheme) {
  return logCount(errorRate, t.puffs.perDoubling, t.puffs.max);
}

/** One puff: offset from the top of the node, size (0–1). */
export interface Puff {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
}

/**
 * The puffs rising off a node at wall time `timeMs`. Each slot loops over
 * the theme's lifeMs, staggered, drifting out on its own heading and up,
 * growing then shrinking away; slot j shows at slotScale(count, j).
 */
export function puffs(
  count: number,
  timeMs: number,
  t: Theme = defaultTheme,
): Puff[] {
  const p = t.puffs;
  const out: Puff[] = [];
  for (let j = 0; j < p.max; j++) {
    const size = slotScale(count, j);
    if (size <= 0) break;
    const phase = (((timeMs / p.lifeMs + j / p.max) % 1) + 1) % 1;
    // Golden-angle headings spread the puffs around the node.
    const heading = j * 2.399963;
    const r = p.drift * phase;
    out.push({
      x: Math.cos(heading) * r,
      y: p.rise * phase,
      z: Math.sin(heading) * r,
      scale: size * Math.sin(Math.PI * phase),
    });
  }
  return out;
}

/** A node's tooltip: the real numbers behind its look. */
export function nodeTooltip(
  m: NodeMetrics | undefined,
  opts: { readonly broker: boolean },
): string[] {
  if (m === undefined) return ["No data yet"];
  if (m.down) return ["Down: serving nothing", ...errorLine(m)];
  const lines = [
    isOverloaded(m.utilization)
      ? "Overloaded: more arrives than it can serve"
      : `Busy ${utilizationText(m.utilization)}`,
    opts.broker
      ? `Backlog ${count(m.queueDepth)} messages, oldest ${ageText(m.oldestMessageAgeMs)}`
      : `Waiting ${count(m.queueDepth)}`,
    `Served ${rate(m.servedRate)}`,
    ...errorLine(m),
  ];
  if (m.wastedRate > 0.005) lines.push(`Wasted work ${rate(m.wastedRate)}`);
  lines.push(`p50 ${latency(m.p50Ms)} · p99 ${latency(m.p99Ms)}`);
  return lines;
}

function errorLine(m: NodeMetrics): string[] {
  return m.errorRate > 0.005 ? [`Failing ${rate(m.errorRate)}`] : [];
}

const count = (x: number) =>
  x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString("en-US");
const rate = (x: number) => `${x.toFixed(x < 10 ? 2 : 1)} req/s`;
const latency = (x: number | null) =>
  x === null
    ? "—"
    : x < 1000
      ? `${Math.round(x)} ms`
      : `${(x / 1000).toFixed(x < 10_000 ? 2 : 1)} s`;
